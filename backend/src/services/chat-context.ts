import type { WhisperSegment } from "./ml.js";

const CONTEXT_LIMIT = 24_000;
const stopWords = new Set("как где что чем это при ещё для какие какая какой когда кто был была было были они его её нет или мне мы вы их он она оно так это там этот этот".split(" "));

function terms(value: string) {
  return (value.normalize("NFKC").toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) ?? [])
    .filter((word) => word.length >= 3 && !stopWords.has(word))
    .map((word) => /^[а-я]{6,}$/u.test(word) ? word.slice(0, -2) : word);
}

export function selectChatContext(segments: WhisperSegment[], question: string) {
  if (segments.reduce((size, segment) => size + segment.text.length + (segment.speaker?.length ?? 0) + 20, 0) < CONTEXT_LIMIT) {
    return { complete: true, segments };
  }

  const query = [...new Set(terms(question))].slice(0, 24);
  const ranked = segments.map((segment, index) => {
    const words = new Set(terms(segment.text));
    return { index, score: query.reduce((count, word) => count + Number(words.has(word)), 0) };
  }).filter(({ score }) => score > 0).sort((left, right) => right.score - left.score || left.index - right.index);
  const chosen = new Map<number, WhisperSegment>();
  let budget = CONTEXT_LIMIT;
  function include(index: number) {
    const segment = segments[index];
    if (!segment || chosen.has(index)) return;
    const overhead = (segment.speaker?.length ?? 0) + 20;
    if (budget <= overhead) return;
    const text = segment.text.slice(0, Math.min(4500, budget - overhead));
    budget -= text.length + overhead;
    chosen.set(index, { ...segment, text });
  }
  if (ranked.length) {
    for (const { index } of ranked) {
      include(index);
      include(index - 1);
      include(index + 1);
    }
  } else {
    for (let index = 0; index < segments.length && budget > 200; index++) {
      include(index);
      include(segments.length - 1 - index);
    }
  }
  return {
    complete: false,
    segments: Array.from(chosen).sort(([left], [right]) => left - right).map(([, segment]) => segment),
  };
}
