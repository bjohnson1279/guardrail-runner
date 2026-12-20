#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createGuardrailMcpServer } from "./mcpServer.js";

const server = createGuardrailMcpServer();
const transport = new StdioServerTransport();
await server.connect(transport);
