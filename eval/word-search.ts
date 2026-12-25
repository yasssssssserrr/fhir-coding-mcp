// Baseline without a model: how high does a plain word search over the titles rank the expected ICD-10-GM code?
// It is the search behind the search_codes tool.
//   KODIER_CHECK_DATA=<kodier-check>/public/data node eval/word-search.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { wordSearch } from "../src/search.ts";
import { loadCases } from "./run.ts";

if (import.meta.main) {
  const data = process.env.KODIER_CHECK_DATA;
  if (!data) throw new Error("Set KODIER_CHECK_DATA to kodier-check's public/data folder.");
  const codes = JSON.parse(readFileSync(join(data, "icd10gm2026.json"), "utf8")).codes.filter((c: any) => c.terminal);
  const search = wordSearch(codes.map((c: any) => ({ code: c.code, display: c.title })));
  const cases = loadCases().filter((c) => c.task === "diagnosis");
  const ranks = cases.map((c) => search(c.text).findIndex((x) => x.code === c.expected.code) + 1 || Infinity);
  cases.forEach((c, i) => console.log(`${c.id}\t${c.expected.code}\t${ranks[i]}`));
  for (const k of [1, 5, 10]) console.log(`in the first ${k}: ${ranks.filter((r) => r <= k).length} of ${ranks.length}`);
}
