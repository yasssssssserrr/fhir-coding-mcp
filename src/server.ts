import { McpServer } from "@modelcontextprotocol/server";
import { loadLookup, registerCheckCase } from "./check-case.ts";
import { registerTerminologyTools } from "./tools.ts";
import { TxClient } from "./tx.ts";

export const VERSION = "0.1.0";
export const DEFAULT_TX_URL = "http://localhost:8080/fhir";

export interface Config {
  txUrl: string;
  /** Folder with kodier-check's icd10gm2026.json and ops2026.json; check_case is only offered when set. */
  catalogueDir?: string;
}

export function configFromEnv(env: NodeJS.ProcessEnv): Config {
  return { txUrl: env.FHIR_TX_URL || DEFAULT_TX_URL, catalogueDir: env.KODIER_CHECK_DATA || undefined };
}

export function createServer(config: Config): McpServer {
  const server = new McpServer(
    { name: "fhir-coding-mcp", version: VERSION },
    { instructions: "Answer with codes only after checking them with these tools. If a tool says not found or fails, say so instead of giving an unchecked code." },
  );
  registerTerminologyTools(server, new TxClient(config.txUrl));
  if (config.catalogueDir) registerCheckCase(server, loadLookup(config.catalogueDir));
  return server;
}
