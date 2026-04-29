"""FastAPI ML-сервис: транскрипция аудио через WhisperX + диаризация pyannote."""
from __future__ import annotations

import os
import tempfile
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from pipeline import TranscriptionPipeline

load_dotenv()
load_dotenv(Path(__file__).resolve().parent.parent / ".env")

app = FastAPI(title="Audio Transcription Service", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)

pipeline: TranscriptionPipeline | None = None


@app.on_event("startup")
def _startup() -> None:
    global pipeline
    pipeline = TranscriptionPipeline(
        model_name=os.getenv("WHISPER_MODEL", "medium"),
        device=os.getenv("WHISPER_DEVICE", "cpu"),
        compute_type=os.getenv("WHISPER_COMPUTE_TYPE", "int8"),
        hf_token=os.getenv("HUGGINGFACE_TOKEN") or None,
        diarization=os.getenv("DIARIZATION", "true").lower() == "true",
    )


@app.get("/health")
def health() -> dict:
    return {
        "ok": True,
        "model": os.getenv("WHISPER_MODEL", "medium"),
        "device": os.getenv("WHISPER_DEVICE", "cpu"),
        "diarization": pipeline.diarization_enabled if pipeline else False,
    }


@app.post("/transcribe")
async def transcribe(file: UploadFile = File(...)) -> dict:
    if pipeline is None:
        raise HTTPException(503, "Pipeline not ready")

    suffix = Path(file.filename or "audio").suffix or ".bin"
    with tempfile.NamedTemporaryFile(suffix=suffix, delete=False) as tmp:
        tmp.write(await file.read())
        tmp_path = tmp.name

    try:
        result = pipeline.transcribe(tmp_path)
    except Exception as exc:  # noqa: BLE001
        import traceback
        traceback.print_exc()
        raise HTTPException(500, f"Transcription failed: {type(exc).__name__}: {exc}") from exc
    finally:
        try:
            os.unlink(tmp_path)
        except OSError:
            pass

    return result
