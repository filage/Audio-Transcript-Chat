"""Loopback HTTP service for audio transcription and diarization."""

import logging
import tempfile
from threading import Lock
from typing import Literal

from fastapi import FastAPI, Form, HTTPException, UploadFile

from pipeline import CACHE, InvalidAudio, TranscriptionPipeline

# Keep multipart spills on the project drive alongside the decoded waveform.
(CACHE / "tmp").mkdir(parents=True, exist_ok=True)
tempfile.tempdir = str(CACHE / "tmp")

logger = logging.getLogger(__name__)
app = FastAPI(title="АудиоЧат — локальная обработка аудио")
pipeline = TranscriptionPipeline()
inference_lock = Lock()


@app.get("/health")
def health():
    return {"ok": True, "model": pipeline.model_name, "diarization": "ECAPA-TDNN",
            "device": pipeline.device, "computeType": pipeline.compute_type}


@app.post("/transcribe")
def transcribe(file: UploadFile, language: Literal["ru", "en"] | None = Form(default=None),
               job_id: str | None = Form(default=None, pattern=r"^[a-z0-9_-]{1,80}$")):
    try:
        with inference_lock:
            return pipeline.transcribe(file.file, language, job_id)
    except InvalidAudio as error:
        raise HTTPException(422, str(error)) from error
    except Exception as error:
        logger.exception("Local audio processing failed")
        raise HTTPException(503, "Ошибка локальной обработки. Проверьте журнал ML-сервиса.") from error
