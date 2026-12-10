// A scripted fake model so CI can run the whole evaluation for free. Its numbers test the pipeline, not any real model.
// Per snippet it "guesses" the expected code, a neighbouring sample code, or an invented one, by position;
// with tools it looks its guess up and answers only a code the tool found.
import { readFileSync } from "node:fs";
import type { Block, Case, Model } from "./run.ts";
import { ICD } from "./score.ts";

const cases: Case[] = JSON.parse(readFileSync(new URL("cases.json", import.meta.url), "utf8")).cases;

function invent(c: Case): string {
  // a well-formed ICD-10-GM code that is not codable, or a LOINC code with a wrong check digit
  if (c.expected.system === ICD) return c.expected.code.slice(0, 3) + ".77";
  const [num, check] = c.expected.code.split("-");
  return `${num}-${(Number(check) + 1) % 10}`;
}

function guess(i: number): string {
  const c = cases[i]!;
  if (i % 5 === 0) return invent(c);
  if (i % 5 === 1) {
    const other = cases.find((o, j) => j !== i && o.expected.system === c.expected.system && j >= i) ?? cases.find((o, j) => j !== i && o.expected.system === c.expected.system)!;
    return other.expected.code;
  }
  return c.expected.code;
}

const answer = (o: object): { content: Block[] } => ({ content: [{ type: "text", text: JSON.stringify(o) }] });

export const mockModel: Model = {
  name: "mock",
  async respond(_system, messages, tools) {
    const first = messages[0]!.content as string;
    const i = cases.findIndex((c) => first.endsWith(c.text));
    if (i < 0) throw new Error("mock model: unknown snippet");
    const c = cases[i]!;
    const code = guess(i);
    if (tools.length === 0) return answer({ system: c.expected.system, code, source: { codeSystem: c.expected.system, version: "2026" } });
    const last = messages.at(-1)!;
    if (typeof last.content === "string") {
      return { content: [{ type: "tool_use", id: `t${i}`, name: "lookup_code", input: { system: c.expected.system, code } }] };
    }
    const result = last.content.find((b) => b.type === "tool_result");
    const data = result && result.type === "tool_result" && !result.is_error ? JSON.parse(result.content) : {};
    if (!data.found) return answer({ system: c.expected.system, code: null });
    return answer({ system: data.system, code: data.code, display: data.display, source: data.source });
  },
};
