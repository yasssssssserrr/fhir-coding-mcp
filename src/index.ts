#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { configFromEnv, createServer } from "./server.ts";

const config = configFromEnv(process.env);
// stdout carries the protocol; logs go to stderr
console.error(`fhir-coding-mcp: terminology server ${config.txUrl}; check_case ${config.catalogueDir ? "on, catalogue " + config.catalogueDir : "off (KODIER_CHECK_DATA not set)"}`);
await createServer(config).connect(new StdioServerTransport());
