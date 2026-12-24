// Manual runs: printed prompts, the answers file, and its scoring.
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { loadCases, manualPrompts, parseManual, scoreManual } from "./run.ts";
import { ICD, LOINC, type Context } from "./score.ts";

const cases = loadCases();
const ctx: Context = { serviceVersions: { [ICD]: "sample", [LOINC]: "sample" }, inService: async () => false };

test("--print gives one prompt per snippet with the instructions inside", () => {
  const text = manualPrompts(cases);
  for (const c of cases) expect(text).toContain(`### ${c.id}\n`);
  expect(text.match(/Antworte zuletzt nur mit JSON/g)).toHaveLength(cases.length);
});

test("the example answers file scores: text and object answers, version checked only with tools", async () => {
  const entries = parseManual(readFileSync(new URL("answers.example.json", import.meta.url), "utf8"), cases);
  const { rows, markdown } = await scoreManual(entries, cases, ctx, "Claude Desktop");
  expect(rows.map((r) => [r.id, r.withTools, r.category, r.sourceCorrect])).toEqual([
    ["icd-13", false, "exact", true],
    ["icd-13", true, "exact", true],
    ["lab-11", true, "exact", true],
  ]);
  expect(markdown).toContain("Manual run, `Claude Desktop`, 2 snippets (1 without tools, 2 with tools)");
  expect(markdown).not.toContain("Tool calls");
});

test("an answer the app gave as prose without JSON counts as no code", async () => {
  const { rows } = await scoreManual([{ id: "icd-13", withTools: true, answer: "Der Kode ist N18.3." }], cases, ctx, "m");
  expect(rows[0]!.category).toBe("abstained");
});

test("the answers file is checked before anything is scored", () => {
  const bad = (json: unknown) => () => parseManual(JSON.stringify(json), cases);
  expect(bad({ id: "icd-13" })).toThrow("JSON array");
  expect(bad([{ id: "nope", withTools: true, answer: "x" }])).toThrow("unknown id");
  expect(bad([{ id: "icd-13", withTools: "ja", answer: "x" }])).toThrow("withTools");
  expect(bad([{ id: "icd-13", withTools: true, answer: 5 }])).toThrow("answer must be");
  expect(bad([{ id: "icd-13", withTools: true, answer: null }])).toThrow("answer must be");
  expect(bad([{ id: "icd-13", withTools: true, answer: "x" }, { id: "icd-13", withTools: true, answer: "y" }])).toThrow("appears twice");
  expect(() => parseManual("{kaputt", cases)).toThrow();
});
