#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

// Skeleton: tools are added after the Step 0 review.
const server = new McpServer({ name: "fhir-coding-mcp", version: "0.1.0" });
await server.connect(new StdioServerTransport());
