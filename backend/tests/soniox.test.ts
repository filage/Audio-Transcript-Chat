import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { normalizeSoniox, transcribeSoniox, type SonioxToken } from "../src/services/soniox.js";
import { checkTranscript, renderTranscript, speakerStats } from "../src/services/speakers.js";

const token = (text: string, start: number, end: number, speaker?: string, language = "ru", confidence = 0.95): SonioxToken => ({ text, start_ms: start, end_ms: end, speaker, language, confidence });

test("Soniox subwords concatenate, provider voices normalize, unknown voices stay unknown", () => {
  const result = normalizeSoniox([
    token("При", 0, 150, "7"), token("вет", 150, 300, "7"), token("!", 300, 320, "7"),
    token(" Hello", 1000, 1400, "2", "en"), token(" да", 1500, 1700),
    { ...token("<end>", 1800, 1900, "7") },
    { ...token("перевод", 2000, 2200, "7"), translation_status: "translation" },
  ], 3000);
  assert.deepEqual(result.segments.map((segment) => [segment.text, segment.speaker]), [["Привет!", "SPEAKER_00"], ["Hello", "SPEAKER_01"], ["да", null]]);
  assert.equal(result.duration, 3);
  assert.equal(result.diarized, true);
  assert.equal(result.segments[1].language, "en");
  assert.equal(result.segments[0].words[0].confidence, 0.95);
  assert.match(renderTranscript(result.segments, { SPEAKER_00: "Максим" }), /Максим: Привет!/);
});

test("bad timing is excluded and silence does not fabricate speakers", () => {
  const result = normalizeSoniox([token("ошибка", -1, 2, "1"), token("тоже", 50, 20, "2")], 5000);
  assert.deepEqual(result.segments, []);
  assert.equal(result.diarized, false);
  assert.equal(result.duration, 5);
});

test("speaker stats count interval union, quality distinguishes unknown voice and ASR confidence", () => {
  const result = normalizeSoniox([token("Первый", 0, 1000, "1"), token(" второй", 500, 1500, "1"), token("Ответ", 1000, 2000, "2"), token(" неясно", 2200, 2400, undefined, "ru", 0.4)]);
  assert.equal(speakerStats(result.segments)[0].talkTimeSec, 1.5);
  const issues = checkTranscript(result.segments);
  assert(issues.some((issue) => issue.code === "overlap"));
  assert(issues.some((issue) => issue.code === "unassigned"));
  assert(issues.some((issue) => issue.code === "low_asr_confidence"));
});

async function withFixture(run: (file: string) => Promise<void>) {
  const directory = await mkdtemp(path.join(tmpdir(), "soniox-test-"));
  try { const file = path.join(directory, "test.wav"); await writeFile(file, "mock audio"); await run(file); }
  finally { await rm(directory, { recursive: true, force: true }); }
}

function mockClient(statuses: string[] = ["queued", "processing", "completed"], deleteFailure = false) {
  const calls: Array<{ method: string; url: string; body?: any }> = [];
  const client = {
    async post(url: string, body: unknown) { calls.push({ method: "POST", url, body }); return { data: { id: url === "/files" ? "file-1" : "job-1" } }; },
    async get(url: string) {
      calls.push({ method: "GET", url });
      return { data: url.endsWith("/transcript") ? { tokens: [token("Привет", 0, 1000, "1")] } : { status: statuses.shift() ?? "processing", audio_duration_ms: 2000, error_message: "test provider failure" } };
    },
    async delete(url: string) { calls.push({ method: "DELETE", url }); if (deleteFailure) throw new Error("unavailable"); return {}; },
  };
  return { calls, client: client as any };
}

test("async lifecycle enables diarization, language hints, polls, fetches and deletes only its resources", async () => withFixture(async (file) => {
  const mock = mockClient();
  const result = await transcribeSoniox(file, "созвон.wav", { language: "ru" }, { apiKey: "test", pollMs: 0 }, { ...mock, sleep: async () => {} });
  assert.equal(result.segments[0].speaker, "SPEAKER_00");
  const body = mock.calls.find((call) => call.url === "/transcriptions")!.body;
  assert.equal(body.enable_speaker_diarization, true);
  assert.deepEqual(body.language_hints, ["ru"]);
  assert.deepEqual(mock.calls.filter((call) => call.method === "DELETE").map((call) => call.url), ["/transcriptions/job-1", "/files/file-1"]);
}));

test("provider error still deletes job and uploaded audio", async () => withFixture(async (file) => {
  const mock = mockClient(["error"]);
  await assert.rejects(transcribeSoniox(file, "test.wav", undefined, { apiKey: "test" }, { ...mock, sleep: async () => {} }), /test provider failure/);
  assert.equal(mock.calls.filter((call) => call.method === "DELETE").length, 2);
}));

test("missing API key fails before upload", async () => withFixture(async (file) => {
  const mock = mockClient();
  await assert.rejects(transcribeSoniox(file, "test.wav", undefined, { apiKey: "" }, mock), /SONIOX_API_KEY/);
  assert.equal(mock.calls.length, 0);
}));

test("polling has a deadline and cleans up after timeout", async () => withFixture(async (file) => {
  const mock = mockClient(["queued"]);
  await assert.rejects(transcribeSoniox(file, "test.wav", undefined, { apiKey: "test", timeoutMs: 5 }, { ...mock, sleep: async () => { await new Promise((resolve) => setTimeout(resolve, 8)); } }), /время ожидания/);
  assert.equal(mock.calls.filter((call) => call.method === "DELETE").length, 2);
}));

test("cleanup failures preserve transcript and surface an explicit warning", async () => withFixture(async (file) => {
  const mock = mockClient(["completed"], true);
  const result = await transcribeSoniox(file, "test.wav", undefined, { apiKey: "test" }, { ...mock, sleep: async () => {} });
  assert.equal(result.segments.length, 1);
  assert.equal(result.warnings!.length, 2);
}));
