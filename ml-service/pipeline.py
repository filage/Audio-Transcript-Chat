"""Local transcription with faster-whisper and ECAPA speaker embeddings."""

import os
import sys
import tempfile
import logging
from checkpoints import Checkpoints, boundaries, language_label
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
from pathlib import Path
from typing import BinaryIO

# Conda's app-local C++ runtime can shadow the newer Windows runtime that
# native wheels such as ONNX Runtime were built with.
if sys.platform == "win32" and (Path(sys.base_prefix) / "conda-meta").is_dir():
    from ctypes import WinDLL

    system32 = Path(os.environ["SystemRoot"]) / "System32"
    for dll in ("vcruntime140.dll", "vcruntime140_1.dll", "msvcp140.dll", "msvcp140_1.dll", "msvcp140_2.dll"):
        library = system32 / dll
        if library.is_file():
            WinDLL(str(library))

import av
import numpy as np
import onnxruntime as ort
from faster_whisper import WhisperModel, BatchedInferencePipeline
from faster_whisper.utils import download_model
from faster_whisper.vad import VadOptions, get_speech_timestamps
from huggingface_hub import hf_hub_download
from huggingface_hub.errors import LocalEntryNotFoundError

from diarization import SAMPLE_RATE, Turn, SpeakerTimeline, align_sentences, bridge_missing_words, build_turns, cluster_embeddings, speech_windows, stabilize

CACHE = Path(__file__).resolve().parent / "cache"
VAD = {"min_silence_duration_ms": 320, "speech_pad_ms": 100}
ECAPA_REPO = "Pawls2theWall/equivl-ecapa-voxceleb-onnx"
ECAPA_REVISION = "4393ad2afd9af3621bcf602ac49e380c9de8306b"
ECAPA_FILE = "model_fp16.onnx"


class InvalidAudio(ValueError):
    pass


def decode_audio(source: BinaryIO) -> np.ndarray:
    resampler = av.AudioResampler(format="flt", layout="mono", rate=SAMPLE_RATE)
    with av.open(source, mode="r") as container:
        if not container.streams.audio:
            raise InvalidAudio("Файл не содержит аудиодорожки.")
        CACHE.mkdir(exist_ok=True)
        with tempfile.TemporaryFile(dir=CACHE) as pcm:
            for frame in container.decode(audio=0):
                for output in resampler.resample(frame):
                    pcm.write(output.to_ndarray().tobytes())
            for output in resampler.resample(None):
                pcm.write(output.to_ndarray().tobytes())
            if not pcm.tell():
                return np.empty(0, dtype=np.float32)
            pcm.flush()
            return np.memmap(pcm, dtype=np.float32, mode="r")


def stable_language(samples, previous=None):
    """Only override the recurring ru/be confusion. Keep multilingual for other switches."""
    languages = {code for code, _ in samples}
    if not languages or languages - {"ru", "be"}:
        return None
    russian = [score for code, score in samples if code == "ru"]
    if len(languages) == 1 and len(samples) >= 2 and min(score for _, score in samples) >= .55:
        if languages != {"be"} or previous != "ru":
            return samples[0][0]
    if "be" in languages and russian and (max(russian) >= .80 or len(russian) >= 2):
        return "ru"
    if previous == "ru":
        return "ru"
    return None


def choose_device():
    requested = os.getenv("WHISPER_DEVICE", "auto")
    if requested != "auto":
        return requested
    try:
        import ctranslate2
        if not ctranslate2.get_cuda_device_count():
            return "cpu"
        if sys.platform == "win32":
            import ctypes
            folder = Path(sys.prefix) / "Lib/site-packages/nvidia"
            for package in ("cuda_nvrtc", "cublas"):
                location = folder / package / "bin"
                if location.is_dir() and str(location) not in os.environ["PATH"].split(os.pathsep):
                    os.environ["PATH"] = str(location) + os.pathsep + os.environ["PATH"]
            ctypes.WinDLL(str(folder / "cublas/bin/cublas64_12.dll"))
        if "int8_float16" in ctranslate2.get_supported_compute_types("cuda"):
            return "cuda"
    except (OSError, RuntimeError, ValueError):
        logging.info("CUDA unavailable, using CPU")
    return "cpu"


class TranscriptionPipeline:
    def __init__(self):
        self.model_name = os.getenv("WHISPER_MODEL", "medium")
        self.device = choose_device()
        self.compute_type = os.getenv("WHISPER_COMPUTE_TYPE", "int8_float16" if self.device == "cuda" else "int8")
        self.threshold = float(os.getenv("ECAPA_COSINE_THRESHOLD", "0.38"))
        if not 0 < self.threshold < 1:
            raise ValueError("ECAPA_COSINE_THRESHOLD must be between 0 and 1.")
        self.threads = max(1, min(4, (os.cpu_count() or 2) // 2))
        self.beam = max(1, int(os.getenv("WHISPER_BEAM_SIZE", "1")))
        self._asr = None
        self._ecapa = None

    def _load_asr(self):
        if self._asr is None:
            model = self.model_name
            if not Path(model).is_dir():
                cache = str(CACHE / "whisper")
                try:
                    cached = Path(download_model(model, cache_dir=cache, local_files_only=True))
                except LocalEntryNotFoundError:
                    cached = None
                if cached and all((cached / name).is_file() for name in ("config.json", "model.bin", "tokenizer.json")):
                    model = str(cached)
                else:
                    model = download_model(model, cache_dir=cache)
            self._asr = WhisperModel(
                model, device=self.device, compute_type=self.compute_type, cpu_threads=min(6, os.cpu_count() or 2),
            )
        return self._asr

    def _recognize(self, audio: np.ndarray, language: str | None, previous=None):
        if language is None and len(audio) >= SAMPLE_RATE * 12:
            model = self._load_asr()
            hop = SAMPLE_RATE * 30
            samples = []
            for start in range(0, len(audio)-SAMPLE_RATE*9, hop):
                clip = audio[start:start+hop]
                if not np.any(clip):
                    continue
                code, probability, _ = model.detect_language(audio=clip)
                samples.append((code, probability))
                if code not in ("ru", "be"):
                    break
            language = stable_language(samples, previous)
        engine = self._load_asr()
        options = {}
        # Batch only after confirming one language. A language switch inside a
        # VAD chunk can otherwise drop speech at the start of the next turn.
        if self.device == "cuda" and language is not None and len(audio) > 30 * SAMPLE_RATE:
            engine = BatchedInferencePipeline(model=engine)
            options["batch_size"] = 4
        segments, info = engine.transcribe(
            audio, language=language, word_timestamps=True, vad_filter=True, vad_parameters=VAD,
            condition_on_previous_text=False, beam_size=self.beam, multilingual=language is None, **options,
        )
        return segments, info.language

    def _parts(self, audio, language, store, silent=()):
        pending, languages = [], []
        spans = list(boundaries(audio))
        store.report(total=len(audio) / SAMPLE_RATE, parts=len(spans))
        for index, (start, end) in enumerate(spans):
            key = f"speech-{start}-{end}"
            part = store.read(key)
            if part is None and start in silent:
                part = dict(rows=[], language=None)
                store.save(key, part)
            if part is None:
                rows = []
                segments, detected = self._recognize(audio[start:end], language, languages[-1] if languages else None)
                offset = start / SAMPLE_RATE
                for segment in segments:
                    words = [dict(start=offset+w.start, end=offset+w.end, word=w.word,
                                  confidence=float(w.probability))
                             for w in segment.words or [] if w.word.strip()]
                    if not words and segment.text.strip():
                        words.append(dict(start=offset+segment.start, end=offset+segment.end,
                                          text=segment.text.strip(), word=segment.text, words=[]))
                    rows.extend(words)
                    store.report(seconds=min(end / SAMPLE_RATE, offset + segment.end))
                part = dict(rows=rows, language=detected)
                store.save(key, part)
            pending.extend(part["rows"])
            if part["rows"]:
                languages.append(part["language"])
            store.report(seconds=end / SAMPLE_RATE, saved=index+1)
        return pending, language_label(languages, " ".join(w["word"] for w in pending))

    def _load_embeddings_model(self):
        if self._ecapa is None:
            model_args = {
                "repo_id": ECAPA_REPO, "filename": ECAPA_FILE, "revision": ECAPA_REVISION,
                "cache_dir": str(CACHE / "hf" / "hub"),
            }
            try:
                model = hf_hub_download(**model_args, local_files_only=True)
            except LocalEntryNotFoundError:
                model = hf_hub_download(**model_args)
            options = ort.SessionOptions()
            options.intra_op_num_threads = self.threads
            self._ecapa = ort.InferenceSession(model, sess_options=options, providers=["CPUExecutionProvider"])
        return self._ecapa

    def _diarize(self, audio: np.ndarray, store, regions):
        cached = store.read("turns")
        if cached is not None:
            store.report(voices=1)
            return [Turn(**turn) for turn in cached]
        windows = speech_windows(regions)
        if not windows:
            store.report(voices=1)
            return []
        encoder = self._load_embeddings_model()
        embeddings = []
        for i, window in enumerate(windows):
            if i % 16 == 0:
                store.report(voices=i / len(windows))
            clip = audio[window.start:window.end]
            # Pad bursts shorter than 0.5 seconds before the feature extractor.
            clip = np.pad(clip, (0, max(0, SAMPLE_RATE // 2 - len(clip))))
            (embedding,) = encoder.run(["embedding"], {"waveform": clip[np.newaxis, :]})
            embeddings.append(embedding.reshape(-1))
        vectors = np.stack(embeddings)
        labels = cluster_embeddings(vectors, self.threshold)
        turns = build_turns(windows, stabilize(windows, vectors, labels, self.threshold))
        store.save("turns", [asdict(t) for t in turns])
        store.report(voices=1)
        return turns

    def transcribe(self, source: BinaryIO, language: str | None, job_id=None):
        try:
            return self._transcribe(source, language, job_id)
        except (RuntimeError, ValueError, OSError) as exc:
            if self.device != "cuda" or isinstance(exc, InvalidAudio) or not any(
                key in str(exc).lower() for key in ("cuda", "cublas", "cudnn", "out of memory", "int8_float16")
            ):
                raise
            logging.warning("GPU unavailable during inference. Resuming locally on CPU.")
            self._asr = None
            self.device, self.compute_type = "cpu", "int8"
            source.seek(0)
            return self._transcribe(source, language, job_id)

    def _transcribe(self, source: BinaryIO, language: str | None, job_id=None):
        try:
            audio = decode_audio(source)
        except InvalidAudio:
            raise
        except (av.error.FFmpegError, OSError, ValueError) as error:
            raise InvalidAudio("Не удалось прочитать аудиодорожку. Проверьте формат файла.") from error
        if not audio.size:
            raise InvalidAudio("Аудиодорожка пуста.")

        store = Checkpoints(CACHE / "jobs" / job_id if job_id else None,
                            [3, self.model_name, language, len(audio), self.threshold, self.beam])
        # Reuse speech detection on retries. Don't run language detection on silent blocks.
        activity = store.read("activity")
        if activity is None:
            regions, silent = [], []
            spans = list(boundaries(audio))
            store.report(total=len(audio) / SAMPLE_RATE, parts=len(spans))
            for start, end in spans:
                found = get_speech_timestamps(audio[start:end], VadOptions(**VAD))
                if not found:
                    silent.append(start)
                for region in found:
                    regions.append(dict(start=start+region["start"], end=start+region["end"]))
            activity = dict(regions=regions, silent=silent)
            store.save("activity", activity)
        # Both stages read the same waveform and converge when the words get speaker labels.
        with ThreadPoolExecutor(max_workers=2) as executor:
            recognition = executor.submit(self._parts, audio, language, store, set(activity["silent"]))
            diarization = executor.submit(self._diarize, audio, store, activity["regions"])
            pending, detected_language = recognition.result()
            turns = diarization.result()

        timeline = SpeakerTimeline(turns)
        segments = []
        for word in pending:
            word["speaker"] = timeline.speaker_at(word["start"], word["end"])
        bridge_missing_words(pending)
        align_sentences(pending)
        for word in pending:
            if "words" in word:
                word.pop("word")
                segments.append(word)
                continue
            last = segments[-1] if segments else None
            # Whisper may tokenize a hyphenated suffix separately at a change of voice.
            if (last and last["words"] and word["word"].startswith("-")
                    and word["start"] - last["end"] < .15):
                word["speaker"] = last["speaker"]
            if (last and last["words"] and last["speaker"] == word["speaker"]
                    and word["start"] - last["end"] < 1.2 and word["end"] - last["start"] <= 18
                    and not (last["end"] - last["start"] >= 7 and last["text"].rstrip().endswith((".", "!", "?")))):
                last["end"] = max(last["end"], word["end"])
                last["text"] += word["word"]
                last["words"].append(word)
            else:
                segments.append({
                    "start": word["start"], "end": word["end"], "text": word["word"],
                    "speaker": word["speaker"], "words": [word],
                })
        # Intro music can trigger VAD without yielding any words. Number only
        # the voices that actually occur in the transcript.
        names = {}
        for segment in segments:
            segment["text"] = segment["text"].strip()
            old = segment["speaker"]
            if old:
                segment["speaker"] = names.setdefault(old, f"SPEAKER_{len(names):02d}")
                for word in segment["words"]:
                    word["speaker"] = segment["speaker"]

        return {
            "language": detected_language,
            "duration": len(audio) / SAMPLE_RATE,
            "segments": segments,
            "fullText": " ".join(segment["text"] for segment in segments),
            "diarized": any(segment["speaker"] for segment in segments),
            "speakerTimeline": [dict(asdict(turn), speaker=names[turn.speaker])
                                for turn in turns if turn.speaker in names],
        }
