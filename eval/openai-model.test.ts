// The adapter for local models, against a stub chat completions server.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, test } from "vitest";
import { isLoopback, ModelTimeout, openaiModel, toChatMessages } from "./openai-model.ts";
import { toClaml } from "./release.ts";
import { loadCases, runCase, type Tool } from "./run.ts";

let server: Server | undefined;
afterEach(() => {
  server?.closeAllConnections();
  server?.close();
});

/** Answers the replies in order and records the requests; undefined never answers. */
async function stub(replies: (object | undefined)[], status = 200) {
  const requests: { url?: string; auth?: string; body: any }[] = [];
  server = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
    const reply = replies[requests.length - 1];
    if (reply) res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, requests };
}
const says = (content: string) => ({ choices: [{ message: { content } }], usage: { prompt_tokens: 7, completion_tokens: 3 } });
const calls = (name: string, args: string) => ({ choices: [{ message: { content: null, tool_calls: [{ id: "c1", type: "function", function: { name, arguments: args } }] } }] });
const tools: Tool[] = [{ name: "lookup_code", description: "d", input_schema: { type: "object" } }];
const c = loadCases()[0]!;

test("a tool call goes out and its result comes back in chat completions form", async () => {
  const { base, requests } = await stub([calls("lookup_code", '{"code":"D64.9"}'), says('{"system":"s","code":"D64.9"}')]);
  const mcp: any = { callTool: async (x: any) => ({ content: [{ text: JSON.stringify(x) }] }) };
  const run = await runCase(openaiModel("m", `${base}/`, { apiKey: "k", reasoningEffort: "low" }), c, mcp, tools);
  expect(run).toMatchObject({ answer: { code: "D64.9" }, toolCalls: 1, tools: ["lookup_code"], inputTokens: 7, outputTokens: 3 });
  expect(requests[0]).toMatchObject({ url: "/v1/chat/completions", auth: "Bearer k", body: { model: "m", temperature: 0, reasoning_effort: "low", tools: [{ type: "function", function: { name: "lookup_code" } }] } });
  expect(requests[1]!.body.messages.slice(-2)).toEqual([
    { role: "assistant", content: "", tool_calls: [{ id: "c1", type: "function", function: { name: "lookup_code", arguments: '{"code":"D64.9"}' } }] },
    { role: "tool", tool_call_id: "c1", content: '{"name":"lookup_code","arguments":{"code":"D64.9"}}' },
  ]);
});

test("an invented tool or unreadable arguments are reported to the model, not thrown", async () => {
  const { base, requests } = await stub([calls("nope", "{kaputt"), says('{"code":null}')]);
  const mcp: any = { callTool: async () => Promise.reject(new Error("Unknown tool nope")) };
  const run = await runCase(openaiModel("m", base), c, mcp, tools);
  expect(run.error).toBeUndefined();
  expect(requests[1]!.body.messages.at(-1)).toMatchObject({ role: "tool", content: "Unknown tool nope" });
});

test("a timeout is recorded for the snippet; other failures end the run", async () => {
  const slow = await stub([undefined]);
  expect((await runCase(openaiModel("m", slow.base, { timeoutMs: 50 }), c, null, [])).error).toContain("no answer within");
  server!.closeAllConnections();
  server!.close();
  await expect(openaiModel("m", slow.base).respond("s", [], [])).rejects.toThrow("not reachable");
  const missing = await stub([{ error: "model not found" }], 404);
  const failed = openaiModel("m", missing.base).respond("s", [], []);
  await expect(failed).rejects.toThrow("404");
  await expect(failed).rejects.not.toBeInstanceOf(ModelTimeout);
});

test("only this machine counts as local", () => {
  for (const u of ["http://localhost:11434/v1", "http://127.0.0.1:8000/v1", "http://[::1]:1234/v1"]) expect(isLoopback(u), u).toBe(true);
  for (const u of ["https://api.example.com/v1", "http://localhost.example.com/v1", "http://192.168.1.5/v1"]) expect(isLoopback(u), u).toBe(false);
});

test("plain messages keep their role", () => {
  expect(toChatMessages("s", [{ role: "user", content: "u" }])).toEqual([{ role: "system", content: "s" }, { role: "user", content: "u" }]);
});

test("the release holds codable codes only, with escaped titles", () => {
  const xml = toClaml([{ code: "N18", title: "x", terminal: false }, { code: "N18.3", title: 'A & "B" <C>', terminal: true }]);
  expect(xml).toContain('<Class code="N18.3" kind="category">');
  expect(xml).toContain("A &amp; &quot;B&quot; &lt;C&gt;");
  expect(xml).not.toContain('"N18"');
});

test("an answer cut off at the token limit is not a model that declined, and its tool calls are not run", async () => {
  const { base } = await stub([{ choices: [{ finish_reason: "length", message: { content: "", tool_calls: [{ id: "c", function: { name: "lookup_code", arguments: '{"co' } }] } }] }]);
  const mcp: any = { callTool: async () => { throw new Error("must not be called"); } };
  expect(await runCase(openaiModel("m", base), c, mcp, tools)).toMatchObject({ toolCalls: 0, error: "cut off at the token limit" });
});
