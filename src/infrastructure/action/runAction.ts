import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { runCli } from "../cli/cli.js";
import type { SarifLog } from "../cli/sarifFormatter.js";

type SarifResult = SarifLog["runs"][number]["results"][number];

const COMMAND_BY_LEVEL = { error: "error", warning: "warning", note: "notice" } as const;

const escapeData = (text: string): string =>
  text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
const escapeProperty = (text: string): string =>
  escapeData(text).replace(/:/g, "%3A").replace(/,/g, "%2C");

function annotation(command: string, properties: Record<string, string | number | undefined>, message: string): string {
  const props = Object.entries(properties)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => `${key}=${escapeProperty(String(value))}`)
    .join(",");
  return `::${command} ${props}::${escapeData(message)}\n`;
}

/** Prints text that may quote scanned files, with workflow commands switched off around it. */
function printInert(write: (text: string) => void, text: string): void {
  if (text === "") return;
  const token = randomUUID();
  write(`::stop-commands::${token}\n${text.endsWith("\n") ? text : `${text}\n`}::${token}::\n`);
}

function readInputs(env: NodeJS.ProcessEnv): {
  text: (name: string) => string | undefined;
  flag: (name: string, fallback: boolean) => boolean;
} {
  const text = (name: string): string | undefined =>
    env[`INPUT_${name.toUpperCase().replace(/-/g, "_")}`]?.trim() || undefined;
  return {
    text,
    flag: (name, fallback) => {
      const value = text(name)?.toLowerCase();
      if (value === undefined) return fallback;
      if (value !== "true" && value !== "false") {
        throw new Error(`Input ${name} must be true or false (got "${value}").`);
      }
      return value === "true";
    }
  };
}

function workspacePrefix(workspace: string, repoRoot: string): string {
  const path = relative(workspace, repoRoot).replace(/\\/g, "/");
  return path === "" || path === ".." || path.startsWith("../") || isAbsolute(path) ? "" : `${path}/`;
}

/**
 * GitHub Action entry point: runs the CLI with the action's inputs, annotates
 * findings, writes a SARIF file and sets the step outputs. Returns the CLI's
 * exit code (0 passed, 1 policy failed, 2 usage or input error).
 */
export async function runAction(env: NodeJS.ProcessEnv, write: (text: string) => void): Promise<number> {
  const setOutput = (name: string, value: string): void => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${name}=${value}\n`, "utf8");
  };
  const fail = (message: string): number => {
    write(annotation("error", { title: "guardrail-runner" }, message));
    setOutput("result", "error");
    return 2;
  };

  try {
    const inputs = readInputs(env);
    const workspace = resolve(env.GITHUB_WORKSPACE ?? ".");
    const repoRoot = resolve(workspace, inputs.text("repo") ?? ".");
    const annotate = inputs.flag("annotations", true);

    // One timestamp for both passes, so that an allowlist entry cannot expire between them.
    const args = ["--repo", repoRoot, "--collected-at", new Date().toISOString()];
    for (const name of ["ruleset", "fail-on", "repo-id"]) {
      const value = inputs.text(name);
      if (value) args.push(`--${name}`, value);
    }
    for (const name of ["config", "coverage", "openapi", "baseline"]) {
      const value = inputs.text(name);
      if (value) args.push(`--${name}`, resolve(workspace, value));
    }
    if (inputs.flag("require-coverage", false)) args.push("--require-coverage");
    if (inputs.flag("scan-content", false)) args.push("--scan-content");
    if (!inputs.flag("inline-ignores", true)) args.push("--no-inline-ignores");

    let summary = "";
    const notes: string[] = [];
    const exitCode = await runCli(args, {
      stdout: (text) => (summary += text),
      stderr: (text) => notes.push(text.trimEnd())
    });
    if (exitCode === 2) return fail(notes.join("\n"));

    let sarifText = "";
    const sarifExitCode = await runCli([...args, "--format", "sarif"], {
      stdout: (text) => (sarifText += text),
      stderr: () => undefined
    });
    if (sarifExitCode !== exitCode) {
      return fail("The scanned files changed while the audit was running.");
    }

    const sarif = JSON.parse(sarifText) as SarifLog;
    const results = sarif.runs.flatMap((run) => run.results);
    const prefix = workspacePrefix(workspace, repoRoot);
    for (const result of results) {
      for (const { physicalLocation } of result.locations) {
        physicalLocation.artifactLocation.uri = prefix + physicalLocation.artifactLocation.uri;
      }
    }

    const sarifFile = inputs.text("sarif-file")
      ? resolve(workspace, inputs.text("sarif-file") ?? "")
      : join(env.RUNNER_TEMP ?? tmpdir(), "guardrail-runner.sarif");
    mkdirSync(dirname(sarifFile), { recursive: true });
    writeFileSync(sarifFile, `${JSON.stringify(sarif, null, 2)}\n`, "utf8");

    const active = results.filter((result: SarifResult) => result.baselineState !== "unchanged");
    printInert(write, summary);
    if (annotate) {
      for (const note of notes) write(annotation("warning", { title: "guardrail-runner" }, note));
      for (const result of active) {
        const location = result.locations[0]?.physicalLocation;
        write(
          annotation(
            COMMAND_BY_LEVEL[result.level],
            { file: location?.artifactLocation.uri, line: location?.region?.startLine, title: result.ruleId },
            result.message.text
          )
        );
      }
    } else {
      printInert(write, notes.join("\n"));
    }

    setOutput("result", exitCode === 0 ? "passed" : "failed");
    setOutput("findings", String(active.length));
    setOutput("sarif-file", sarifFile);
    return exitCode;
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err));
  }
}
