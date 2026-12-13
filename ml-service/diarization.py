"""Build a speaker timeline from speech regions and ECAPA embeddings."""

from bisect import bisect_right
from dataclasses import dataclass

import numpy as np

SAMPLE_RATE = 16_000
WINDOW = int(1.6 * SAMPLE_RATE)
STEP = int(0.7 * SAMPLE_RATE)


@dataclass(frozen=True)
class Window:
    start: int
    end: int
    left: int
    right: int


@dataclass(frozen=True)
class Turn:
    start: float
    end: float
    speaker: str


def speech_windows(regions: list[dict[str, int]]) -> list[Window]:
    """Assign each overlap between windows at the midpoint of their centers."""
    windows = []
    for region in regions:
        start, end = region["start"], region["end"]
        if end <= start:
            continue
        last = max(start, end - WINDOW)
        count = (last - start + STEP - 1) // STEP + 1
        starts = np.linspace(start, last, count, dtype=int)
        ends = np.minimum(starts + WINDOW, end)
        centers = (starts + ends) // 2
        boundaries = [start, *list((centers[:-1] + centers[1:]) // 2), end]
        windows.extend(
            Window(int(left), int(right), int(boundaries[index]), int(boundaries[index + 1]))
            for index, (left, right) in enumerate(zip(starts, ends))
        )
    return windows


def cluster_embeddings(embeddings: np.ndarray, threshold: float) -> list[int]:
    """Group recordings by cosine similarity, with no supplied speaker count."""
    if len(embeddings) == 0:
        return []
    vectors = embeddings / np.maximum(np.linalg.norm(embeddings, axis=1, keepdims=True), 1e-8)
    sums: list[np.ndarray] = []
    centers: list[np.ndarray] = []
    for vector in vectors:
        similarities = centers @ vector if centers else np.empty(0)
        nearest = int(similarities.argmax()) if similarities.size else -1
        if nearest == -1 or similarities[nearest] < threshold:
            sums.append(vector.copy())
            centers.append(vector.copy())
        else:
            sums[nearest] += vector
            centers[nearest] = sums[nearest] / max(float(np.linalg.norm(sums[nearest])), 1e-8)
    # A centroid may move closer to an earlier one as it gains more windows.
    index = 0
    while index < len(centers):
        for other in range(index - 1, -1, -1):
            if float(centers[index] @ centers[other]) >= threshold:
                sums[other] += sums[index]
                centers[other] = sums[other] / max(float(np.linalg.norm(sums[other])), 1e-8)
                del sums[index]
                del centers[index]
                index = other
                break
        else:
            index += 1
    # Revisit early assignments with the centroids estimated from the full recording.
    labels = (vectors @ np.asarray(centers).T).argmax(axis=1)
    # Refine the online estimates using all windows, independent of input order
    # within each cluster. Drop empty centroids after reassignment.
    for _ in range(5):
        means = np.stack([vectors[labels == k].mean(axis=0) for k in np.unique(labels)])
        means /= np.maximum(np.linalg.norm(means, axis=1, keepdims=True), 1e-8)
        updated = (vectors @ means.T).argmax(axis=1)
        if np.array_equal(updated, labels):
            break
        labels = updated
    # Refinement can bring two formerly distinct centroids very close.
    # Merge only well-supported duplicates, recomputing after each merge.
    while True:
        ids, counts = np.unique(labels, return_counts=True)
        supported = ids[counts >= 5]
        if len(supported) < 2:
            break
        means = np.stack([vectors[labels == k].mean(axis=0) for k in supported])
        means /= np.maximum(np.linalg.norm(means, axis=1, keepdims=True), 1e-8)
        similarity = means @ means.T
        np.fill_diagonal(similarity, -1)
        i, j = np.unravel_index(similarity.argmax(), similarity.shape)
        if similarity[i, j] < max(.78, threshold):
            break
        labels[labels == supported[j]] = supported[i]
    return np.unique(labels, return_inverse=True)[1].tolist()


def bridge_missing_words(words: list[dict]) -> None:
    """Fill short gaps only with matching context on both sides."""
    left = -1
    for right, word in enumerate(words):
        if not word["speaker"]:
            continue
        if left >= 0 and 1 < right-left <= 3:
            prev = words[left]
            gap = word["start"] - prev["end"]
            if (prev["speaker"] == word["speaker"] and 0 <= gap <= 0.85
                    and not prev["word"].rstrip().endswith((".", "!", "?", "…"))
                    and word["start"] - words[right-1]["end"] <= 0.45
                    and words[left+1]["start"] - prev["end"] <= 0.45):
                for missing in words[left+1:right]:
                    missing["speaker"] = word["speaker"]
        left = right


def align_sentences(words: list[dict]) -> None:
    """Nudge a boundary by at most one short word when punctuation supports it."""
    for i in range(1, len(words)-1):
        left, word, right = words[i-1:i+2]
        a, b = left["speaker"], right["speaker"]
        if not a or not b or a == b or word["speaker"] not in (None, a, b):
            continue
        if word["end"]-word["start"] > .72:
            continue
        before = left["word"].rstrip()
        token = word["word"].strip()
        after = right["word"].strip()
        if not token or not after:
            continue
        if (token[0].islower() and token.endswith((".", "!", "?", "…"))
                and not before.endswith((".", "!", "?", "…"))
                and after[0].isupper() and word["start"]-left["end"] <= .15):
            word["speaker"] = a
        elif (word["speaker"] is None and before.endswith((".", "!", "?", "…"))
              and token[0].isupper() and after[0].islower()
              and right["start"]-word["end"] <= .15):
            word["speaker"] = b


def stabilize(windows: list[Window], embeddings: np.ndarray, labels: list[int], threshold: float) -> list[int]:
    """Reconcile small, weak clusters with recurring voices in their vicinity."""
    if len(labels) < 12:
        return labels
    counts = np.bincount(labels)
    centers = {}
    for k in set(labels):
        mean = embeddings[np.asarray(labels) == k].mean(axis=0)
        centers[k] = mean / max(float(np.linalg.norm(mean)), 1e-8)
    stable = [k for k in centers if counts[k] >= min(12, max(6, len(labels)*0.05))]
    if not stable:
        return labels
    result = labels.copy()
    for i, k in enumerate(labels):
        if k in stable:
            continue
        nearby = {labels[j] for j in range(max(0,i-6), min(len(labels),i+7))
                  if labels[j] in stable and abs(windows[j].left-windows[i].left) < SAMPLE_RATE*4}
        if not nearby:
            continue
        if counts[k] == 1 and windows[i].end-windows[i].start < SAMPLE_RATE//2:
            # A single padded burst is insufficient evidence for a new speaker.
            result[i] = -1
            continue
        scores = sorted(((float(centers[k] @ centers[j]), j) for j in nearby), reverse=True)
        similarity, nearest = scores[0]
        margin = similarity - (scores[1][0] if len(scores) > 1 else 0)
        if similarity >= threshold * 0.85 or (counts[k] <= 4 and margin >= .07
                and similarity >= threshold * .55):
            result[i] = nearest
        elif counts[k] == 1 and len(nearby) > 1 and windows[i].right-windows[i].left < SAMPLE_RATE:
            result[i] = -1
    # A short, ambiguous island between two stretches of the same stable
    # voice can be a boundary artefact. Keep acoustically distinct replies.
    i = 1
    while i < len(result)-1:
        j = i + 1
        while j < len(result) and result[j] == result[i]:
            j += 1
        outer, inner = result[i-1], result[i]
        if (j < len(result) and outer == result[j] and inner != outer
                and outer in stable and inner in stable and j-i <= 2
                and windows[j-1].right-windows[i].left <= 1.65*SAMPLE_RATE
                and windows[j].left-windows[i-1].right <= 3.2*SAMPLE_RATE):
            part = embeddings[i:j]
            norm = np.maximum(np.linalg.norm(part, axis=1, keepdims=True), 1e-8)
            scores = part / norm
            margin = scores @ (centers[inner] - centers[outer])
            if max(margin) < .24 and min(scores @ centers[outer]) >= .24:
                result[i:j] = [outer] * (j-i)
        i = j
    return result


def build_turns(windows: list[Window], labels: list[int]) -> list[Turn]:
    turns: list[Turn] = []
    names: dict[int, str] = {}
    for window, label in zip(windows, labels, strict=True):
        if label == -1:
            continue
        speaker = names.setdefault(label, f"SPEAKER_{len(names):02d}")
        start, end = window.left / SAMPLE_RATE, window.right / SAMPLE_RATE
        if turns and turns[-1].speaker == speaker and start == turns[-1].end:
            turns[-1] = Turn(turns[-1].start, end, speaker)
        else:
            turns.append(Turn(start, end, speaker))
    return turns


class SpeakerTimeline:
    def __init__(self, turns: list[Turn]):
        self.turns = turns
        self.ends = [turn.end for turn in turns]

    def speaker_at(self, start: float, end: float) -> str | None:
        if start == end:
            index = bisect_right(self.ends, start)
            if index < len(self.turns) and self.turns[index].start <= start:
                return self.turns[index].speaker
            return None
        overlap: dict[str, float] = {}
        index = bisect_right(self.ends, start)
        while index < len(self.turns):
            turn = self.turns[index]
            if turn.start >= end:
                break
            overlap[turn.speaker] = overlap.get(turn.speaker, 0) + min(end, turn.end) - max(start, turn.start)
            index += 1
        if not overlap:
            return None
        speaker = max(overlap, key=overlap.get)
        # Leave words straddling a change or outside detected speech for manual review.
        return speaker if overlap[speaker] >= 0.6 * (end - start) else None
