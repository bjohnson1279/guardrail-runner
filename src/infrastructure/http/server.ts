#!/usr/bin/env node
import { buildServer } from "./app.js";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "127.0.0.1";

const server = await buildServer({ logger: true });
await server.listen({ port, host });
