import { createRequire } from "node:module";

// src/infrastructure and dist/infrastructure are both two levels below package.json.
const pkg = createRequire(import.meta.url)("../../package.json") as { version: string };

export const VERSION = pkg.version;
export const REPOSITORY_URL = "https://github.com/bjohnson1279/guardrail-runner";
