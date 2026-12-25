import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runAction } from "../../src/infrastructure/action/runAction.js";
import { runCli } from "../../src/infrastructure/cli/cli.js";
import type { SarifLog } from "../../src/infrastructure/cli/sarifFormatter.js";

const VIOLATION = 'import { readFileSync } from "node:fs";\nexport const x = 1;\n';

interface Result {
  code: number;
  log: string;
  outputs: Record<string, string>;
  sarif: () => SarifLog;
}

/** A workspace whose `subdir` holds one DDD-001 ERROR on line 1. */
function makeWorkspace(subdir = ""): string {
  const dir = mkdtempSync(join(tmpdir(), "gr-action-"));
  mkdirSync(join(dir, subdir, "src/domain"), { recursive: true });
  writeFileSync(join(dir, subdir, "src/domain/Ledger.ts"), VIOLATION);
  return dir;
}

async function run(workspace: string, inputs: Record<string, string> = {}): Promise<Result> {
  const temp = mkdtempSync(join(tmpdir(), "gr-action-temp-"));
  const outputFile = join(temp, "output");
  writeFileSync(outputFile, "");
  let log = "";
  const env: NodeJS.ProcessEnv = {
    GITHUB_WORKSPACE: workspace,
    GITHUB_OUTPUT: outputFile,
    RUNNER_TEMP: temp
  };
  for (const [name, value] of Object.entries(inputs)) env[`INPUT_${name.toUpperCase().replace(/-/g, "_")}`] = value;
  const code = await runAction(env, (t) => (log += t));
  const outputs = Object.fromEntries(
    readFileSync(outputFile, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)])
  );
  return { code, log, outputs, sarif: () => JSON.parse(readFileSync(outputs["sarif-file"] ?? "", "utf8")) as SarifLog };
}

describe("runAction", () => {
  it("fails on a violation, annotates it and writes SARIF", async () => {
    const r = await run(makeWorkspace(), { ruleset: "ddd-strict" });
    expect(r.code).toBe(1);
    expect(r.log).toContain("Status: FAILED");
    expect(r.log).toMatch(/^::error file=src\/domain\/Ledger\.ts,line=1,title=DDD-001::/m);
    expect(r.outputs).toMatchObject({ result: "failed", findings: "1" });
    expect(r.sarif().runs[0]?.results).toHaveLength(1);
  });

  it("passes a clean workspace", async () => {
    const r = await run(mkdtempSync(join(tmpdir(), "gr-action-clean-")));
    expect(r.code).toBe(0);
    expect(r.log).not.toMatch(/^::(error|warning|notice)/m);
    expect(r.outputs).toMatchObject({ result: "passed", findings: "0" });
  });

  it("reports paths from the workspace root when a subdirectory is scanned", async () => {
    const r = await run(makeWorkspace("packages/api"), { repo: "packages/api", ruleset: "ddd-strict" });
    expect(r.log).toContain("::error file=packages/api/src/domain/Ledger.ts,line=1,");
    expect(r.sarif().runs[0]?.results[0]?.locations[0]?.physicalLocation.artifactLocation.uri).toBe(
      "packages/api/src/domain/Ledger.ts"
    );
  });

  it("annotates and counts only findings that are not in the baseline", async () => {
    const dir = makeWorkspace();
    const silent = { stdout: () => undefined, stderr: () => undefined };
    await runCli(
      ["--repo", dir, "--repo-id", "acme", "--ruleset", "ddd-strict", "--format", "json", "--out", join(dir, "base.json")],
      silent
    );
    const inputs = { ruleset: "ddd-strict", baseline: "base.json", "repo-id": "acme" };
    const unchanged = await run(dir, inputs);
    expect(unchanged.code).toBe(0);
    expect(unchanged.log).not.toMatch(/^::error/m);
    expect(unchanged.outputs).toMatchObject({ result: "passed", findings: "0" });

    writeFileSync(join(dir, "src/domain/Order.ts"), VIOLATION);
    const added = await run(dir, inputs);
    expect(added.code).toBe(1);
    expect(added.log).toContain("::error file=src/domain/Order.ts,");
    expect(added.log).not.toContain("::error file=src/domain/Ledger.ts");
    expect(added.outputs).toMatchObject({ result: "failed", findings: "1" });
  });

  it("resolves file inputs from the workspace and applies fail-on", async () => {
    const dir = makeWorkspace();
    writeFileSync(
      join(dir, "policy.json"),
      JSON.stringify({ extends: "ddd-strict", rules: { "DDD-001": { severity: "WARN" } } })
    );
    const lenient = await run(dir, { config: "policy.json", "sarif-file": "out.sarif" });
    expect(lenient.code).toBe(0);
    expect(lenient.log).toMatch(/^::warning file=/m);
    expect(lenient.outputs["sarif-file"]).toBe(join(dir, "out.sarif"));
    expect((await run(dir, { config: "policy.json", "fail-on": "WARN" })).code).toBe(1);
  });

  it("reports inline-ignored findings when inline-ignores is false", async () => {
    const dir = makeWorkspace();
    writeFileSync(join(dir, "src/domain/Ledger.ts"), `// guardrail-ignore-next-line DDD-001 -- Boot loader\n${VIOLATION}`);
    expect((await run(dir, { ruleset: "ddd-strict" })).code).toBe(0);
    expect((await run(dir, { ruleset: "ddd-strict", "inline-ignores": "false" })).code).toBe(1);
  });

  it("exits 2 with an error annotation on a usage error", async () => {
    const r = await run(makeWorkspace(), { ruleset: "nope" });
    expect(r.code).toBe(2);
    expect(r.log).toMatch(/^::error title=guardrail-runner::.*nope/m);
    expect(r.outputs).toEqual({ result: "error" });
  });

  it("exits 2 when required coverage is missing", async () => {
    const r = await run(makeWorkspace(), { ruleset: "quality-gates", "require-coverage": "true" });
    expect(r.code).toBe(2);
  });

  it("rejects a boolean input that is neither true nor false", async () => {
    const r = await run(makeWorkspace(), { "inline-ignores": "no" });
    expect(r.code).toBe(2);
    expect(r.log).toContain("inline-ignores");
  });

  it("rejects a value that looks like an option", async () => {
    const r = await run(makeWorkspace(), { ruleset: "--no-inline-ignores" });
    expect(r.code).toBe(2);
  });

  it("keeps scanned text from running as a workflow command", async () => {
    const dir = makeWorkspace();
    const reason = "x\n::add-mask::pwned";
    writeFileSync(
      join(dir, "guardrail.config.json"),
      JSON.stringify({ extends: "ddd-strict", allowlist: [{ ruleId: "DDD-001", reason, expiresOn: "2020-01-01" }] })
    );
    const r = await run(dir);
    const token = /^::stop-commands::(\S+)$/m.exec(r.log)?.[1];
    expect(token).toBeTruthy();
    const outside = r.log.replace(/^::stop-commands::(\S+)\n[\s\S]*?^::\1::$/gm, "");
    expect(outside).not.toMatch(/^::add-mask/m);
  });

  it("can turn annotations off", async () => {
    const r = await run(makeWorkspace(), { ruleset: "ddd-strict", annotations: "false" });
    expect(r.code).toBe(1);
    expect(r.log).not.toMatch(/^::error/m);
  });
});
