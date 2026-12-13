import { test } from "node:test";
import assert from "node:assert/strict";
import { analyzeTranscript } from "../src/services/analysis.js";
import { env } from "../src/env.js";

test("long transcript is analyzed through the final segment, retaining absolute times and speaker IDs", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.OPENROUTER_API_KEY;
  env.OPENROUTER_API_KEY = "test";
  const requests: string[] = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(String(init?.body));
    requests.push(body.messages[1].content);
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ summary: "Сводка части", tasks: [{ text: "Подготовить отчёт", assignee: "SPEAKER_00" }], facts: [], keywords: ["отчёт"], sentimentOverall: "neutral" }) } }] }), { status: 200 });
  };
  try {
    const result = await analyzeTranscript([
      { start: 0, end: 100, text: "Начало ".repeat(5000), speaker: "SPEAKER_00", words: [] },
      { start: 7200, end: 7202, text: "ФИНАЛЬНЫЙ_МАРКЕР", speaker: "SPEAKER_01", words: [] },
    ], "ru");
    assert(requests.length > 1);
    assert(requests.some((request) => request.includes("ФИНАЛЬНЫЙ_МАРКЕР") && request.includes("[120:00 SPEAKER_01]")));
    assert.equal(result.tasks.length, requests.length);
    assert.equal(result.speakers.length, 2);
    assert.deepEqual(result.keywords, ["отчёт"]);
  } finally { globalThis.fetch = originalFetch; env.OPENROUTER_API_KEY = originalKey; }
});

test("malformed model output reports failure instead of pretending analysis succeeded", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = env.OPENROUTER_API_KEY;
  env.OPENROUTER_API_KEY = "test";
  globalThis.fetch = async () => new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] }), { status: 200 });
  try { await assert.rejects(analyzeTranscript([{ start: 0, end: 1, text: "Привет", words: [] }]), /некорректную структуру/); }
  finally { globalThis.fetch = originalFetch; env.OPENROUTER_API_KEY = originalKey; }
});
