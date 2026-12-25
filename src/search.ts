// Word search over the concepts of a value set: BM25 over the display texts, in memory.

export interface Concept {
  code: string;
  display: string;
}

const words = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [];

/** Concepts that share a word with the text, best match first. */
export function wordSearch<C extends Concept>(concepts: C[]): (text: string) => C[] {
  const docs = concepts.map((concept) => {
    const all = words(concept.display);
    const counts = new Map<string, number>();
    for (const w of all) counts.set(w, (counts.get(w) ?? 0) + 1);
    return { concept, counts, length: all.length };
  });
  const average = docs.reduce((n, d) => n + d.length, 0) / (docs.length || 1) || 1;
  const holding = new Map<string, number>();
  for (const d of docs) for (const w of d.counts.keys()) holding.set(w, (holding.get(w) ?? 0) + 1);
  return (text) => {
    const query = new Set(words(text));
    return docs
      .map(({ concept, counts, length }) => {
        let score = 0;
        for (const w of query) {
          const f = counts.get(w);
          if (!f) continue;
          const n = holding.get(w)!;
          score += (Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * f * 2.2) / (f + 1.2 * (0.25 + (0.75 * length) / average));
        }
        return { concept, score };
      })
      .filter((d) => d.score > 0)
      .sort((a, b) => b.score - a.score)
      .map((d) => d.concept);
  };
}
