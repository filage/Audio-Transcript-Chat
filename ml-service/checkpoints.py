"""One immutable upload per chat. Commit parts before reporting them saved."""
import json
import re
from threading import Lock
from pathlib import Path
from diarization import SAMPLE_RATE


def boundaries(audio, seconds=120):
    # Cut at the quietest 80 ms near the target; never discard samples.
    import numpy as np
    start = 0
    hop = SAMPLE_RATE * seconds
    radius = min(hop // 5, SAMPLE_RATE * 6)
    while len(audio) - start > hop + radius:
        left = start + hop - radius
        width = SAMPLE_RATE * 80 // 1000
        samples = audio[left:left + (2 * radius // width) * width]
        power = np.mean(samples.reshape(-1, width) ** 2, axis=1)
        end = left + int(power.argmin()) * width + width // 2
        yield start, end
        start = end
    yield start, len(audio)


def language_label(languages, text):
    if len(set(languages)) > 1 or (len(re.findall(r"[А-Яа-яЁё]+", text)) >= 8
                                   and len(re.findall(r"[A-Za-z]+", text)) >= 8):
        return "mixed"
    return languages[0] if languages else "unknown"


class Checkpoints:
    def __init__(self, directory: Path | None, signature):
        self.directory = directory
        self.signature = signature
        self.lock = Lock()
        self.status = {}
        if directory:
            directory.mkdir(parents=True, exist_ok=True)

    def read(self, key):
        if self.directory:
            try:
                item = json.loads((self.directory / (key + ".json")).read_text("utf8"))
                if item["signature"] == self.signature:
                    return item["data"]
            except (OSError, ValueError, KeyError, TypeError):
                pass
        return None

    def save(self, key, data):
        if self.directory:
            tmp = self.directory / (key + ".tmp")
            tmp.write_text(json.dumps(dict(signature=self.signature, data=data),
                                      ensure_ascii=False, allow_nan=False, default=float), "utf8")
            tmp.replace(self.directory / (key + ".json"))

    def report(self, **fields):
        with self.lock:
            self.status.update(fields)
            try:
                self.save("progress", self.status)
            except PermissionError:
                pass  # A concurrent Windows reader can briefly block replacement.
