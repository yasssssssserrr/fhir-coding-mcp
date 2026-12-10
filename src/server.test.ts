import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { expect, test } from "vitest";

test("server starts over stdio and answers tools/list", async () => {
  const client = new Client({ name: "test", version: "0" });
  await client.connect(new StdioClientTransport({ command: "node", args: ["dist/index.js"] }));
  const { tools } = await client.listTools();
  expect(Array.isArray(tools)).toBe(true);
  await client.close();
});
