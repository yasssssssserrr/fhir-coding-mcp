// Runs a model on every snippet twice, without and with the MCP tools, and scores the answers.
//   EVAL_MODEL=mock node eval/run.ts                       scripted fake model, free (CI)
//   EVAL_MODEL=<anthropic model id> node eval/run.ts --yes  real model, costs money; needs ANTHROPIC_API_KEY
//   EVAL_BASE_URL=http://localhost:11434/v1 EVAL_MODEL=<model> node eval/run.ts   local model behind an OpenAI-compatible API
//   node eval/run.ts --print                              prompts to paste into a chat app (manual run, no API)
//   EVAL_MODEL="<label>" node eval/run.ts --score answers.json   scores answers collected by hand
// Env: EVAL_API_KEY (optional, for EVAL_BASE_URL), EVAL_TIMEOUT_S (default 600, per answer) and EVAL_REASONING (reasoning_effort, e.g. none or low) for EVAL_BASE_URL, FHIR_TX_URL (default http://localhost:8080/fhir), KODIER_CHECK_DATA (optional: ICD-10-GM 2026 catalogue for "not codable").
import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { icdKey } from "../src/vendor/kodier-check/catalog.ts";
import { TxClient, param } from "../src/tx.ts";
import { categorise, ICD, LOINC, sourceCorrect, type Answer, type Category, type Context } from "./score.ts";
import { mockModel } from "./mock-model.ts";
import { isLoopback, ModelTimeout, openaiModel } from "./openai-model.ts";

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
  respond(system: string, messages: Message[], tools: Tool[]): Promise<{ content: Block[]; /** the token or context limit ended the answer */ cutOff?: boolean; usage?: { input_tokens: number; output_tokens: number } }>;
}

const NAMES: Record<string, string> = { [ICD]: "ICD-10-GM", [LOINC]: "LOINC" };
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
      const body = (await res.json()) as any;
      return { ...body, cutOff: body.stop_reason === "max_tokens" };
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

const userMessage = (c: Case) => `${c.task === "diagnosis" ? "Diagnose" : "Laborwert"}: ${c.text}`;

interface Run {
  answer: Answer;
  toolCalls: number;
  /** Names of the tools called, in order. */
  tools: string[];
  inputTokens: number;
  outputTokens: number;
  /** Why there is no final answer. Such a run is "unfinished", not a model that declined. */
  error?: string;
}

export async function runCase(model: Model, c: Case, mcp: Client | null, tools: Tool[]): Promise<Run> {
  const messages: Message[] = [{ role: "user", content: userMessage(c) }];
  const run: Run = { answer: {}, toolCalls: 0, tools: [], inputTokens: 0, outputTokens: 0 };
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    let res: Awaited<ReturnType<Model["respond"]>>;
    try {
      res = await model.respond(SYSTEM_PROMPT, messages, tools);
    } catch (e) {
      if (!(e instanceof ModelTimeout)) throw e;
      run.error = e.message;
      return run;
    }
    run.inputTokens += res.usage?.input_tokens ?? 0;
    run.outputTokens += res.usage?.output_tokens ?? 0;
    messages.push({ role: "assistant", content: res.content });
    // a tool call cut in half must not be run
    const uses = res.cutOff ? [] : res.content.filter((b) => b.type === "tool_use");
    if (uses.length === 0 || !mcp) {
      run.answer = parseAnswer(res.content.map((b) => (b.type === "text" ? b.text : "")).join("\n"));
      if (res.cutOff && !run.answer.code) run.error = "cut off at the token limit";
      return run;
    }
    const results: Block[] = [];
    for (const u of uses) {
      run.toolCalls++;
      run.tools.push(u.name);
      // a tool name or arguments the model made up are its mistake to see, not a reason to end the evaluation
      const r: any = await mcp.callTool({ name: u.name, arguments: u.input }).catch((e: Error) => ({ content: [{ text: e.message }], isError: true }));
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
  const cases = loadCases();
  const txUrl = process.env.FHIR_TX_URL || "http://localhost:8080/fhir";
  if (process.argv.includes("--print")) return void console.log(manualPrompts(cases));
  const scoreIndex = process.argv.indexOf("--score");
  if (scoreIndex >= 0) {
    const file = process.argv[scoreIndex + 1];
    if (!file) throw new Error("--score needs the path of the answers file.");
    const label = process.env.EVAL_MODEL || "manual";
    const ctx = await makeContext(txUrl, process.env.KODIER_CHECK_DATA);
    return writeReport(`manual-${label}`, await scoreManual(parseManual(readFileSync(file, "utf8"), cases), cases, ctx, label));
  }
  const modelName = process.env.EVAL_MODEL;
  if (!modelName) throw new Error("Set EVAL_MODEL (mock, an Anthropic model id, or a local model with EVAL_BASE_URL), or use --print / --score.");
  const baseUrl = process.env.EVAL_BASE_URL;
  const free = modelName === "mock" || (baseUrl !== undefined && isLoopback(baseUrl));
  if (!free && !process.argv.includes("--yes")) {
    console.error(`This calls ${modelName} roughly ${cases.length * 3} to ${cases.length * 6} times (${cases.length} snippets, without and with tools).`);
    console.error("Estimate: roughly 0.6 M input and 0.05 M output tokens. Check the model's current price, then rerun with --yes.");
    process.exit(2);
  }
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (modelName !== "mock" && !baseUrl && !apiKey) throw new Error("ANTHROPIC_API_KEY is not set.");
  const model =
    modelName === "mock" ? mockModel
    : baseUrl ? openaiModel(modelName, baseUrl, { apiKey: process.env.EVAL_API_KEY, timeoutMs: Number(process.env.EVAL_TIMEOUT_S || 600) * 1000, reasoningEffort: process.env.EVAL_REASONING })
    : anthropicModel(modelName, apiKey!);
  const settings = baseUrl ? `reasoning ${process.env.EVAL_REASONING || "as the server sets it"}, ${process.env.EVAL_TIMEOUT_S || 600} s per answer` : undefined;
  // kept when a run ends early, so that hours of answers are not lost
  const partial = `${resultBase(model.name)}.partial.jsonl`;
  rmSync(partial, { force: true });
  writeReport(model.name, await evaluate(model, cases, txUrl, process.env.KODIER_CHECK_DATA, settings, (row) => appendFileSync(partial, JSON.stringify(row) + "\n")));
  rmSync(partial, { force: true });
}

function resultBase(name: string): string {
  const dir = fileURLToPath(new URL("results/", import.meta.url));
  mkdirSync(dir, { recursive: true });
  return `${dir}${name.replace(/[^\w.-]/g, "_")}`;
}

function writeReport(name: string, report: { meta: Record<string, unknown>; rows: unknown[]; markdown: string }) {
  const base = resultBase(name);
  writeFileSync(`${base}.json`, JSON.stringify({ ...report.meta, rows: report.rows }, null, 1));
  writeFileSync(`${base}.md`, report.markdown);
  console.log(report.markdown);
}

export async function makeContext(txUrl: string, catalogueDir?: string): Promise<Context> {
  const tx = new TxClient(txUrl);
  return {
    serviceVersions: Object.fromEntries(await Promise.all([ICD, LOINC].map(async (s) => [s, (await tx.codeSystem(s))?.version ?? "unknown"]))),
    icdCatalogue: loadCatalogue(catalogueDir),
    async inService(system, code) {
      const { status, body } = await tx.get("CodeSystem/$validate-code", { url: system, code });
      return status === 200 && param(body, "result") === true;
    },
  };
}

// ---- manual runs: a person pastes the prompts into a chat app (e.g. Claude Desktop with this server) and collects the answers

/** One message per snippet: the instructions and the snippet together, since a chat app has no separate system prompt. */
export function manualPrompts(cases: Case[]): string {
  return cases.map((c) => `### ${c.id}\n\n${SYSTEM_PROMPT}\n\n${userMessage(c)}\n`).join("\n");
}

export interface ManualEntry {
  id: string;
  withTools: boolean;
  /** The app's reply as text (the JSON is taken out of it) or the JSON answer itself. */
  answer: string | Answer;
}

/** Reads and checks an answers file: a JSON array of { id, withTools, answer }. */
export function parseManual(json: string, cases: Case[]): ManualEntry[] {
  const data = JSON.parse(json);
  if (!Array.isArray(data)) throw new Error("answers file: expected a JSON array of { id, withTools, answer }");
  const ids = new Set(cases.map((c) => c.id));
  const seen = new Set<string>();
  return data.map((e: any, i: number) => {
    if (!e || typeof e !== "object" || !ids.has(e.id)) throw new Error(`answers file, entry ${i}: unknown id ${JSON.stringify(e?.id)}`);
    if (typeof e.withTools !== "boolean") throw new Error(`answers file, entry ${i}: withTools must be true or false`);
    if (typeof e.answer !== "string" && (typeof e.answer !== "object" || e.answer === null)) throw new Error(`answers file, entry ${i}: answer must be text or an object`);
    const key = `${e.id}|${e.withTools}`;
    if (seen.has(key)) throw new Error(`answers file, entry ${i}: ${e.id} with withTools=${e.withTools} appears twice`);
    seen.add(key);
    return { id: e.id, withTools: e.withTools, answer: e.answer };
  });
}

export async function scoreManual(entries: ManualEntry[], cases: Case[], ctx: Context, label: string) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const rows = [];
  for (const e of entries) {
    const c = byId.get(e.id)!;
    const answer = typeof e.answer === "string" ? parseAnswer(e.answer) : e.answer;
    const category = await categorise(answer, c.expected, ctx);
    rows.push({ id: e.id, task: c.task, withTools: e.withTools, category, sourceCorrect: category === "abstained" ? null : sourceCorrect(answer, c.expected.system, e.withTools, ctx.serviceVersions[c.expected.system]!), answer, toolCalls: 0, inputTokens: 0, outputTokens: 0 });
  }
  const meta = { model: label, manual: true, cases: new Set(entries.map((e) => e.id)).size, serviceVersions: ctx.serviceVersions, catalogue: ctx.icdCatalogue !== undefined, date: new Date().toISOString().slice(0, 10) };
  return { rows, ...summarise(rows, meta) };
}

export async function evaluate(model: Model, cases: Case[], txUrl: string, catalogueDir?: string, settings?: string, onRow: (row: object) => void = () => {}) {
  const ctx = await makeContext(txUrl, catalogueDir);

  // The server gets only what it needs, not the API key.
  const mcp = new Client({ name: "fhir-coding-mcp-eval", version: "0" });
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...getDefaultEnvironment(), FHIR_TX_URL: txUrl }, stderr: "ignore" }));
  const tools: Tool[] = (await mcp.listTools()).tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));

  const rows = [];
  for (const c of cases) {
    for (const withTools of [false, true]) {
      const run = await runCase(model, c, withTools ? mcp : null, withTools ? tools : []);
      const category: Category = run.error ? "unfinished" : await categorise(run.answer, c.expected, ctx);
      rows.push({ id: c.id, task: c.task, withTools, category, sourceCorrect: category === "abstained" || category === "unfinished" ? null : sourceCorrect(run.answer, c.expected.system, withTools, ctx.serviceVersions[c.expected.system]!), ...run });
      onRow(rows.at(-1)!);
      process.stderr.write(".");
    }
  }
  await mcp.close();
  process.stderr.write("\n");

  return { rows, ...summarise(rows, { model: model.name, settings, cases: cases.length, serviceVersions: ctx.serviceVersions, catalogue: ctx.icdCatalogue !== undefined, date: new Date().toISOString().slice(0, 10) }) };
}

export function summarise(rows: { task?: Case["task"]; withTools: boolean; category: Category; sourceCorrect: boolean | null; toolCalls: number; inputTokens: number; outputTokens: number; error?: string }[], meta: Record<string, unknown>) {
  const cols = [false, true].map((t) => {
    const r = rows.filter((x) => x.withTools === t);
    const n = r.length || 1;
    const count = (c: Category) => r.filter((x) => x.category === c).length;
    const exactIn = (task: Case["task"]) => {
      const t = r.filter((x) => x.task === task);
      return `${t.filter((x) => x.category === "exact").length} of ${t.length}`;
    };
    const pct = (k: number) => `${k} (${Math.round((100 * k) / n)} %)`;
    return {
      exact: pct(count("exact")),
      exactIcd: exactIn("diagnosis"),
      exactLoinc: exactIn("lab"),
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
      unfinished: pct(count("unfinished")),
      cutOff: String(r.filter((x) => x.error?.startsWith("cut off")).length),
      timedOut: String(r.filter((x) => x.error?.startsWith("no answer")).length),
      turnLimit: String(r.filter((x) => x.error?.startsWith("no final answer")).length),
    };
  });
  const line = (label: string, k: keyof (typeof cols)[0]) => `| ${label} | ${cols[0]![k]} | ${cols[1]![k]} |`;
  const counts = rows.filter((x) => !x.withTools).length + " without tools, " + rows.filter((x) => x.withTools).length + " with tools";
  const serviceVersions = Object.entries((meta.serviceVersions ?? {}) as Record<string, string>);
  const versions = serviceVersions.map(([s, v]) => `${NAMES[s] ?? s} \`${v}\``).join(", ");
  const samples = serviceVersions.filter(([, v]) => v === "sample").map(([s]) => NAMES[s] ?? s);
  const markdown = [
    meta.manual
      ? `Manual run, \`${meta.model}\`, ${meta.cases} snippets (${counts}), terminology service versions ${versions}, ${meta.date}. Answers were collected by hand in a chat app: model version, settings and other enabled tools are not controlled, and tool calls are not recorded.`
      : `Model \`${meta.model}\`, ${meta.cases} snippets, terminology service versions ${versions}, ${meta.date}${meta.settings ? `, ${meta.settings}` : ""}.`,
    meta.catalogue ? "ICD-10-GM codes not in the service were checked against the BfArM 2026 catalogue." : "No ICD-10-GM catalogue given: codes not in the service are not checked for existence.",
    ...(samples.length
      ? [`**Biased towards the run with tools for ${samples.join(" and ")}:** the service held only its sample there, which is exactly the set of expected codes, so the tools reject every other real code and search among those few only.`]
      : []),
    "",
    "| | without tools | with tools |",
    "|---|---|---|",
    line("Exact match", "exact"),
    line("  ICD-10-GM diagnoses", "exactIcd"),
    line("  LOINC laboratory tests", "exactLoinc"),
    line("Invalid (malformed + not codable)", "invalid"),
    line("  malformed (format, LOINC check digit)", "malformed"),
    line("  not a codable ICD-10-GM 2026 code", "notCodable"),
    line("Well-formed, not in the service (LOINC: existence not verifiable)", "outside"),
    line("Another code the service holds", "wrong"),
    line("Other code system (or another URL for it)", "wrongSystem"),
    line("Model gave no code", "abstained"),
    ...(meta.manual
      ? []
      : [
          line("Run without a final answer", "unfinished"),
          line("  cut off at the token limit", "cutOff"),
          line("  timed out", "timedOut"),
          line(`  still calling tools after ${MAX_TURNS} turns`, "turnLimit"),
        ]),
    line("Cited source correct", "source"),
    ...(meta.manual ? [] : [line("Tool calls", "toolCalls"), line("Tokens", "tokens")]),
    "",
  ].join("\n");
  return { meta, markdown };
}

if (import.meta.main) await main();
