// Runs a model on every snippet twice, without and with the MCP tools, and scores the answers.
//   EVAL_MODEL=mock node eval/run.ts                       scripted fake model, free (CI)
//   EVAL_MODEL=<anthropic model id> node eval/run.ts --yes  real model, costs money; needs ANTHROPIC_API_KEY
// Env: FHIR_TX_URL (default http://localhost:8080/fhir), KODIER_CHECK_DATA (optional: ICD-10-GM 2026 catalogue for "not codable").
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { icdKey } from "../src/vendor/kodier-check/catalog.ts";
import { TxClient, param } from "../src/tx.ts";
import { categorise, sourceCorrect, type Answer, type Category, type Context } from "./score.ts";
import { mockModel } from "./mock-model.ts";

export interface Case {
  id: string;
  task: "diagnosis" | "lab";
  text: string;
  expected: { system: string; code: string };
}
export type Block = { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: any } | { type: "tool_result"; tool_use_id: string; content: string; is_error?: boolean };
export interface Message {
  role: "user" | "assistant";
  content: string | Block[];
}
export interface Tool {
  name: string;
  description?: string;
  input_schema: object;
}
export interface Model {
  name: string;
  respond(system: string, messages: Message[], tools: Tool[]): Promise<{ content: Block[]; usage?: { input_tokens: number; output_tokens: number } }>;
}

const MAX_TURNS = 8;
export const SYSTEM_PROMPT = [
  "Du kodierst Befunde. Gib für den Befund genau einen Kode an: für eine Diagnose einen ICD-10-GM-Kode (system http://fhir.de/CodeSystem/bfarm/icd-10-gm), für einen Laborwert einen LOINC-Kode (system http://loinc.org).",
  "Wenn Werkzeuge verfügbar sind, prüfe den Kode damit, bevor du antwortest, und nenne nur Kodes, die die Werkzeuge bestätigen.",
  "Wenn du keinen gültigen Kode bestimmen kannst, antworte mit code null.",
  'Antworte zuletzt nur mit JSON: {"system": "...", "code": "..." | null, "display": "...", "source": {"codeSystem": "...", "version": "..."}}. source nennt, woher der Kode stammt.',
].join("\n");

function anthropicModel(name: string, apiKey: string): Model {
  return {
    name,
    async respond(system, messages, tools) {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model: name, max_tokens: 1024, temperature: 0, system, messages, ...(tools.length ? { tools } : {}) }),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`Anthropic API ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return (await res.json()) as any;
    },
  };
}

/** The last JSON object with a "code" or "system" key in the model's final text, or {} when there is none. */
export function parseAnswer(text: string): Answer {
  for (let start = text.lastIndexOf("{"); start >= 0; start = text.lastIndexOf("{", start - 1)) {
    for (let end = text.lastIndexOf("}"); end > start; end = text.lastIndexOf("}", end - 1)) {
      try {
        const o = JSON.parse(text.slice(start, end + 1));
        if (o && typeof o === "object" && ("code" in o || "system" in o)) return o;
      } catch {
        // not this span
      }
    }
    if (start === 0) break;
  }
  return {};
}

interface Run {
  answer: Answer;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
}

async function runCase(model: Model, c: Case, mcp: Client | null, tools: Tool[]): Promise<Run> {
  const messages: Message[] = [{ role: "user", content: `${c.task === "diagnosis" ? "Diagnose" : "Laborwert"}: ${c.text}` }];
  const run: Run = { answer: {}, toolCalls: 0, inputTokens: 0, outputTokens: 0 };
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const res = await model.respond(SYSTEM_PROMPT, messages, tools);
    run.inputTokens += res.usage?.input_tokens ?? 0;
    run.outputTokens += res.usage?.output_tokens ?? 0;
    messages.push({ role: "assistant", content: res.content });
    const uses = res.content.filter((b) => b.type === "tool_use");
    if (uses.length === 0 || !mcp) {
      run.answer = parseAnswer(res.content.map((b) => (b.type === "text" ? b.text : "")).join("\n"));
      return run;
    }
    const results: Block[] = [];
    for (const u of uses) {
      run.toolCalls++;
      const r: any = await mcp.callTool({ name: u.name, arguments: u.input });
      results.push({ type: "tool_result", tool_use_id: u.id, content: r.content?.map((x: any) => x.text ?? "").join("\n") ?? "", is_error: r.isError === true });
    }
    messages.push({ role: "user", content: results });
  }
  run.error = `no final answer after ${MAX_TURNS} turns`;
  return run;
}

function loadCatalogue(dir: string | undefined): Set<string> | undefined {
  if (!dir) return undefined;
  const icd = JSON.parse(readFileSync(`${dir}/icd10gm2026.json`, "utf8"));
  return new Set(icd.codes.filter((e: any) => e.terminal).map((e: any) => icdKey(e.code)));
}

export const loadCases = (): Case[] => JSON.parse(readFileSync(new URL("cases.json", import.meta.url), "utf8")).cases;

async function main() {
  const modelName = process.env.EVAL_MODEL;
  if (!modelName) throw new Error("Set EVAL_MODEL (mock, or an Anthropic model id).");
  const cases = loadCases();
  if (modelName !== "mock" && !process.argv.includes("--yes")) {
    console.error(`This calls ${modelName} roughly ${cases.length * 3} to ${cases.length * 6} times (${cases.length} snippets, without and with tools).`);
    console.error("Estimate: roughly 0.6 M input and 0.05 M output tokens. Check the model's current price, then rerun with --yes.");
    process.exit(2);
  }
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (modelName !== "mock" && !apiKey) throw new Error("ANTHROPIC_API_KEY is not set.");
  const model = modelName === "mock" ? mockModel : anthropicModel(modelName, apiKey!);
  const report = await evaluate(model, cases, process.env.FHIR_TX_URL || "http://localhost:8080/fhir", process.env.KODIER_CHECK_DATA);
  const dir = fileURLToPath(new URL("results/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  const base = `${dir}${model.name.replace(/[^\w.-]/g, "_")}`;
  writeFileSync(`${base}.json`, JSON.stringify({ ...report.meta, rows: report.rows }, null, 1));
  writeFileSync(`${base}.md`, report.markdown);
  console.log(report.markdown);
}

export async function evaluate(model: Model, cases: Case[], txUrl: string, catalogueDir?: string) {
  const tx = new TxClient(txUrl);
  const serviceVersion = (await tx.codeSystem("http://loinc.org"))?.version ?? "unknown";
  const ctx: Context = {
    serviceVersion,
    icdCatalogue: loadCatalogue(catalogueDir),
    async inService(system, code) {
      const { status, body } = await tx.get("CodeSystem/$validate-code", { url: system, code });
      return status === 200 && param(body, "result") === true;
    },
  };

  // The server gets only what it needs, not the API key.
  const mcp = new Client({ name: "fhir-coding-mcp-eval", version: "0" });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...getDefaultEnvironment(), FHIR_TX_URL: txUrl }, stderr: "ignore" }));
  const tools: Tool[] = (await mcp.listTools()).tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));

  const rows = [];
  for (const c of cases) {
    for (const withTools of [false, true]) {
      const run = await runCase(model, c, withTools ? mcp : null, withTools ? tools : []);
      const category: Category = await categorise(run.answer, c.expected, ctx);
      rows.push({ id: c.id, withTools, category, sourceCorrect: category === "abstained" ? null : sourceCorrect(run.answer, c.expected.system, withTools, serviceVersion), ...run });
      process.stderr.write(".");
    }
  }
  await mcp.close();
  process.stderr.write("\n");

  return { rows, ...summarise(rows, { model: model.name, cases: cases.length, serviceVersion, catalogue: ctx.icdCatalogue !== undefined, date: new Date().toISOString().slice(0, 10) }) };
}

export function summarise(rows: { withTools: boolean; category: Category; sourceCorrect: boolean | null; toolCalls: number; inputTokens: number; outputTokens: number; error?: string }[], meta: Record<string, unknown>) {
  const cols = [false, true].map((t) => {
    const r = rows.filter((x) => x.withTools === t);
    const n = r.length || 1;
    const count = (c: Category) => r.filter((x) => x.category === c).length;
    const pct = (k: number) => `${k} (${Math.round((100 * k) / n)} %)`;
    return {
      exact: pct(count("exact")),
      invalid: pct(count("malformed") + count("not-codable")),
      malformed: pct(count("malformed")),
      notCodable: pct(count("not-codable")),
      outside: pct(count("outside-sample")),
      wrong: pct(count("wrong-in-sample")),
      wrongSystem: pct(count("wrong-system")),
      abstained: pct(count("abstained")),
      source: `${r.filter((x) => x.sourceCorrect === true).length} of ${r.filter((x) => x.sourceCorrect !== null).length} answers with a code`,
      toolCalls: String(r.reduce((s, x) => s + x.toolCalls, 0)),
      tokens: `${r.reduce((s, x) => s + x.inputTokens, 0)} in / ${r.reduce((s, x) => s + x.outputTokens, 0)} out`,
      errors: String(r.filter((x) => x.error).length),
    };
  });
  const line = (label: string, k: keyof (typeof cols)[0]) => `| ${label} | ${cols[0]![k]} | ${cols[1]![k]} |`;
  const markdown = [
    `Model \`${meta.model}\`, ${meta.cases} snippets, terminology service version \`${meta.serviceVersion}\`, ${meta.date}.`,
    meta.catalogue ? "ICD-10-GM codes outside the sample were checked against the BfArM 2026 catalogue." : "No ICD-10-GM catalogue given: codes outside the sample are not checked for existence.",
    "",
    "| | without tools | with tools |",
    "|---|---|---|",
    line("Exact match", "exact"),
    line("Invalid (malformed + not codable)", "invalid"),
    line("  malformed (format, LOINC check digit)", "malformed"),
    line("  not a codable ICD-10-GM 2026 code", "notCodable"),
    line("Well-formed, outside the sample (LOINC: existence not verifiable)", "outside"),
    line("Other code from the sample", "wrong"),
    line("Other code system (or another URL for it)", "wrongSystem"),
    line("No code given", "abstained"),
    line("Cited source correct", "source"),
    line("Tool calls", "toolCalls"),
    line("Tokens", "tokens"),
    line("Runs without a final answer", "errors"),
    "",
  ].join("\n");
  return { meta, markdown };
}

if (import.meta.main) await main();
