import { test } from "node:test";
import assert from "node:assert/strict";
import { proofread } from "../src/services/agents/proofreader.js";

const rows = ["Начало", "собрание  в 10 .", "Продолжение"].map(text => ({text, words: [], start: 0, end: 1}));

test("proofreader uses context and never overwrites source", async () => {
  const result = await proofread(rows,1,async opts => {
    assert.equal(JSON.parse(opts.messages[1].content).after, "Продолжение");
    return {content: JSON.stringify({text: "Собрание в 10."}), reasoning_details: null};
  });
  assert.equal(result.mode,"ai");
  assert.equal(rows[1].text,"собрание  в 10 .");
});

test("numeric changes and a missing provider fall back to local typography", async () => {
  for (const result of [await proofread(rows,1), await proofread(rows,1,async () =>
      ({content: JSON.stringify({text:"Собрание в 11."}), reasoning_details:null}))]) {
    assert.equal(result.mode,"local");
    assert.equal(result.text,"Собрание в 10.");
  }
});
