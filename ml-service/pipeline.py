"""Pipeline: WhisperX transcription + pyannote diarization."""
from __future__ import annotations

import gc
from typing import Any

import whisperx

# В новых версиях whisperx DiarizationPipeline переехал в whisperx.diarize
try:
    from whisperx.diarize import DiarizationPipeline as _DiarizationPipeline  # type: ignore
except Exception:  # pragma: no cover
    _DiarizationPipeline = getattr(whisperx, "DiarizationPipeline", None)  # type: ignore


class TranscriptionPipeline:
    def __init__(
        self,
        model_name: str = "medium",
        device: str = "cpu",
        compute_type: str = "int8",
        hf_token: str | None = None,
        diarization: bool = True,
    ) -> None:
        self.model_name = model_name
        self.device = device
        self.compute_type = compute_type
        self.hf_token = hf_token
        self.diarization_enabled = bool(diarization and hf_token)
        # ленивая загрузка
        self._asr = None
        self._diarize_model = None

    def _load_asr(self):
        if self._asr is None:
            self._asr = whisperx.load_model(
                self.model_name,
                self.device,
                compute_type=self.compute_type,
            )
        return self._asr

    def _load_diarize(self):
        if not self.diarization_enabled or _DiarizationPipeline is None:
            return None
        if self._diarize_model is None:
            self._diarize_model = _DiarizationPipeline(
                use_auth_token=self.hf_token,
                device=self.device,
            )
        return self._diarize_model

    def transcribe(self, audio_path: str) -> dict[str, Any]:
        audio = whisperx.load_audio(audio_path)

        # 1. ASR
        asr = self._load_asr()
        result = asr.transcribe(audio, batch_size=8)
        language: str = result.get("language", "en")

        # 2. word-level alignment
        try:
            align_model, metadata = whisperx.load_align_model(
                language_code=language,
                device=self.device,
            )
            aligned = whisperx.align(
                result["segments"],
                align_model,
                metadata,
                audio,
                self.device,
                return_char_alignments=False,
            )
            segments = aligned.get("segments", result["segments"])
            del align_model
            gc.collect()
        except Exception:
            segments = result["segments"]

        # 3. diarization (optional)
        speakers_present = False
        if self.diarization_enabled:
            try:
                diarize_model = self._load_diarize()
                diarize_segments = diarize_model(audio)
                aligned_full = {"segments": segments, "language": language}
                aligned_full = whisperx.assign_word_speakers(diarize_segments, aligned_full)
                segments = aligned_full["segments"]
                speakers_present = True
            except Exception:
                speakers_present = False

        # сериализация
        out_segments = []
        full_text_parts = []
        for seg in segments:
            words_out = []
            for w in seg.get("words", []) or []:
                words_out.append({
                    "start": float(w.get("start") or seg.get("start") or 0.0),
                    "end": float(w.get("end") or seg.get("end") or 0.0),
                    "word": (w.get("word") or "").strip(),
                    "speaker": w.get("speaker"),
                })
            out_segments.append({
                "start": float(seg.get("start") or 0.0),
                "end": float(seg.get("end") or 0.0),
                "text": (seg.get("text") or "").strip(),
                "speaker": seg.get("speaker"),
                "words": words_out,
            })
            full_text_parts.append((seg.get("text") or "").strip())

        duration = max((s["end"] for s in out_segments), default=0.0)

        return {
            "language": language,
            "duration": duration,
            "segments": out_segments,
            "fullText": " ".join(full_text_parts).strip(),
            "diarized": speakers_present,
        }
