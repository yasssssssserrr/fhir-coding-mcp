// Baseline without a model: how high does a plain word search (BM25 over the titles) rank the expected ICD-10-GM code?
//   KODIER_CHECK_DATA=<kodier-check>/public/data node eval/word-search.ts
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCases } from "./run.ts";

const words = (s: string): string[] => s.toLowerCase().match(/[a-zäöüß0-9]{3,}/g) ?? [];

/** Codes, best match first. Only codes that share a word with the text are returned. */
export function wordSearch(codes: { code: string; title: string }[]): (text: string) => string[] {
  const docs = codes.map((c) => ({ code: c.code, words: words(c.title) }));
  const average = docs.reduce((n, d) => n + d.words.length, 0) / docs.length;
  const holding = new Map<string, number>();
  for (const d of docs) for (const w of new Set(d.words)) holding.set(w, (holding.get(w) ?? 0) + 1);
  return (text) => {
    const query = new Set(words(text));
    return docs
      .map((d) => {
        let score = 0;
        for (const w of query) {
          const f = d.words.filter((x) => x === w).length;
          const n = holding.get(w) ?? 0;
          if (f) score += (Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * d.words.length) / average));
        }
        return { code: d.code, score };
      })
      .filter((d) => d.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((d) => d.code);
  };
}

if (import.meta.main) {
  const data = process.env.KODIER_CHECK_DATA;
  if (!data) throw new Error("Set KODIER_CHECK_DATA to kodier-check's public/data folder.");
  const search = wordSearch(JSON.parse(readFileSync(join(data, "icd10gm2026.json"), "utf8")).codes.filter((c: any) => c.terminal));
  const cases = loadCases().filter((c) => c.task === "diagnosis");
  const ranks = cases.map((c) => search(c.text).indexOf(c.expected.code) + 1 || Infinity);
  cases.forEach((c, i) => console.log(`${c.id}\t${c.expected.code}\t${ranks[i]}`));
  for (const k of [1, 5, 10]) console.log(`in the first ${k}: ${ranks.filter((r) => r <= k).length} of ${ranks.length}`);
}
