"""Fetch the 12:50–15:50 extract from leshinsky/ru-youtube-diarization."""
import json
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import wave
import requests

ROOT = Path(__file__).resolve().parent / "cache" / "validation"
URL = "https://huggingface.co/datasets/leshinsky/ru-youtube-diarization/resolve/main/"
START, LENGTH = 770, 180

def chunk(offset, size):
    end = offset + size - 1
    response = requests.get(URL + f"clips/movie_podcast.wav?offset={offset}",
                            headers={"Range": f"bytes={offset}-{end}"}, timeout=90)
    response.raise_for_status()
    if not response.headers.get("Content-Range", "").startswith(f"bytes {offset}-{end}/"):
        raise ValueError("Invalid byte range")
    return response.content

def fetch():
    ROOT.mkdir(parents=True, exist_ok=True)
    metadata = requests.get(URL + "movie_podcast.json", timeout=60)
    metadata.raise_for_status()
    entries = metadata.json()[0]["annotations"][0]["result"]
    ref = []
    for item in entries:
        v = item["value"]
        if item["type"] == "labels" and v["end"] > START and v["start"] < START + LENGTH:
            ref.append([max(0, v["start"]-START), min(LENGTH, v["end"]-START), v["labels"][0]])
    header = chunk(0, 2048)
    offset = header.index(b"data") + 8
    assert header[20:24] == bytes([1,0,2,0]) and int.from_bytes(header[24:28], "little") == 48000
    rate = 48000 * 4
    with ThreadPoolExecutor(5) as pool, wave.open(str(ROOT / "ru-podcast.wav"), "wb") as out:
        out.setparams((2, 2, 48000, 0, "NONE", "NONE"))
        for data in pool.map(lambda sec: chunk(offset + (START+sec)*rate, 10*rate), range(0,LENGTH,10)):
            out.writeframes(data)
    (ROOT / "ru-reference.json").write_text(json.dumps(ref), encoding="utf8")

def evaluate(segments):
    """Score only reference speech with one active speaker, missing speech counts as an error."""
    from itertools import permutations
    import numpy as np
    ref = json.loads((ROOT / "ru-reference.json").read_text())
    labels = sorted({s["speaker"] for s in segments if s.get("speaker")})
    matrix = np.zeros((2, len(labels)+2), dtype=int)
    speakers = sorted({s for _,_,s in ref})
    assert len(speakers) == 2
    for t in np.arange(.05,LENGTH,.1):
        active = {s for a,b,s in ref if a <= t < b}
        if len(active) != 1:
            continue
        row = speakers.index(active.pop())
        pred = next((s.get("speaker") for s in segments if s["start"] <= t < s["end"]), None)
        matrix[row,labels.index(pred) if pred else -1] += 1
    hits = max(matrix[0,i]+matrix[1,j] for i,j in permutations(range(len(labels)+1),2))
    print(labels, matrix.tolist(), "single-speaker reference coverage:", round(100*hits/matrix.sum(),2), "%")


if __name__ == "__main__":
    import sys
    if len(sys.argv) == 1:
        fetch()
    else:
        evaluate(json.loads(Path(sys.argv[1]).read_text(encoding="utf-8-sig"))["segments"])
