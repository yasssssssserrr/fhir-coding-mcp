// A model behind an OpenAI-compatible chat completions API: Ollama, llama.cpp, vLLM or LM Studio on your own machine.
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { Block, Message, Model, Tool } from "./run.ts";

/** A local model that did not answer in time. Recorded for that snippet, so a long run goes on. */
export class ModelTimeout extends Error {}

/** True when the URL points at this machine: no cost, and no snippet leaves it. */
export function isLoopback(baseUrl: string): boolean {
  const host = new URL(baseUrl).hostname;
  return host === "localhost" || host === "[::1]" || /^127\.\d+\.\d+\.\d+$/.test(host);
}

/** The evaluation's messages use Anthropic content blocks; this turns them into chat completions messages. */
export function toChatMessages(system: string, messages: Message[]): object[] {
  const out: object[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (typeof m.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    const text = m.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    if (m.role === "assistant") {
      const calls = m.content.flatMap((b) => (b.type === "tool_use" ? [{ id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input) } }] : []));
      out.push({ role: "assistant", content: text, ...(calls.length ? { tool_calls: calls } : {}) });
    } else {
      for (const b of m.content) if (b.type === "tool_result") out.push({ role: "tool", tool_call_id: b.tool_use_id, content: b.content });
      if (text) out.push({ role: "user", content: text });
    }
  }
  return out;
}

/** Arguments the model wrote. Unreadable JSON is passed on as is, so the server rejects it and the model sees why. */
function parseArguments(raw: unknown): unknown {
  if (typeof raw !== "string") return raw ?? {};
  try {
    return JSON.parse(raw || "{}");
  } catch {
    return { unreadable: raw };
  }
}

/** POST with one deadline for the whole answer. Not fetch: Node's fetch gives up after 300 s without response headers, whatever its signal says. */
function post(url: string, headers: Record<string, string>, body: string, timeoutMs: number): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const fail = (e: Error) => reject(signal.aborted ? new ModelTimeout(`no answer within ${timeoutMs / 1000} s`) : new Error(`Model server at ${url} not reachable: ${e.message}`));
    const send = url.startsWith("https:") ? httpsRequest : httpRequest;
    const req = send(url, { method: "POST", headers: { ...headers, "content-length": Buffer.byteLength(body) }, signal }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
      res.on("error", fail);
    });
    req.on("error", fail);
    req.end(body);
  });
}

export interface LocalOptions {
  apiKey?: string;
  timeoutMs?: number;
  /** Sent as reasoning_effort, for example "none" or "low"; the server's default when missing. */
  reasoningEffort?: string;
}

export function openaiModel(name: string, baseUrl: string, { apiKey, timeoutMs = 600_000, reasoningEffort }: LocalOptions = {}): Model {
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  let calls = 0;
  return {
    name,
    async respond(system: string, messages: Message[], tools: Tool[]) {
      const request = JSON.stringify({
        model: name,
        temperature: 0,
        seed: 1,
        stream: false,
        ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
        messages: toChatMessages(system, messages),
        ...(tools.length ? { tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema } })) } : {}),
      });
      const { status, text } = await post(url, { "content-type": "application/json", ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) }, request, timeoutMs);
      if (status !== 200) throw new Error(`Model server ${status}: ${text.slice(0, 300)}`);
      const body = JSON.parse(text);
      const message = body.choices?.[0]?.message;
      if (!message) throw new Error(`Model server answered without a message: ${text.slice(0, 300)}`);
      const content: Block[] = message.content ? [{ type: "text", text: message.content }] : [];
      for (const c of message.tool_calls ?? []) {
        content.push({ type: "tool_use", id: c.id || `call_${calls++}`, name: c.function?.name ?? "", input: parseArguments(c.function?.arguments) });
      }
      return { content, cutOff: body.choices[0].finish_reason === "length", usage: { input_tokens: body.usage?.prompt_tokens ?? 0, output_tokens: body.usage?.completion_tokens ?? 0 } };
    },
  };
}
