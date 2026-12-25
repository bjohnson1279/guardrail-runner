import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { runCli } from "../src/infrastructure/cli/cli.js";
import type { SarifLog } from "../src/infrastructure/cli/sarifFormatter.js";
import { buildServer } from "../src/infrastructure/http/app.js";

const ROOT = join(import.meta.dirname, "..");
const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  version: string;
  repository: { url: string };
  homepage: string;
  bin: Record<string, string>;
};

async function run(argv: string[]): Promise<{ code: number; out: string }> {
  let out = "";
  const code = await runCli(argv, { stdout: (t) => (out += t), stderr: () => undefined });
  return { code, out };
}

describe("package version", () => {
  it.each(["--version", "-v"])("is printed by %s", async (flag) => {
    expect(await run([flag])).toEqual({ code: 0, out: `${pkg.version}\n` });
  });

  it("is reported in SARIF with the repository as informationUri", async () => {
    const { out } = await run(["--manifest", join(ROOT, "tests/fixtures/clean-baseline.snapshot.json"), "--sarif"]);
    const driver = (JSON.parse(out) as SarifLog).runs[0]?.tool.driver;
    expect(driver?.version).toBe(pkg.version);
    expect(driver?.informationUri).toBe("https://github.com/bjohnson1279/guardrail-runner");
  });

  it("is reported by the HTTP health route", async () => {
    const app = await buildServer();
    const res = await app.inject({ method: "GET", url: "/api/v1/health" });
    await app.close();
    expect(res.json<{ version: string }>().version).toBe(pkg.version);
  });
});

describe("npm tarball", () => {
  it("names the GitHub repository that trusted publishing checks", () => {
    expect(pkg.repository.url).toBe("git+https://github.com/bjohnson1279/guardrail-runner.git");
  });

  it("points every bin at a source entry that starts with a node shebang", () => {
    for (const target of Object.values(pkg.bin)) {
      const source = join(ROOT, target.replace(/^(\.\/)?dist\//, "src/").replace(/\.js$/, ".ts"));
      expect(existsSync(source), source).toBe(true);
      expect(readFileSync(source, "utf8").startsWith("#!/usr/bin/env node\n"), source).toBe(true);
    }
  });
});

describe("action.yml", () => {
  interface ActionFile {
    inputs: Record<string, { default?: string; description: string }>;
    runs: { using: string; steps: Array<{ id?: string; run?: string; env?: Record<string, string> }> };
  }
  const load = (): ActionFile => parse(readFileSync(join(ROOT, "action.yml"), "utf8")) as ActionFile;

  it("hands every input to the runner through the environment", () => {
    const action = load();
    const env = action.runs.steps.find((s) => s.id === "audit")?.env ?? {};
    for (const name of Object.keys(action.inputs)) {
      expect(env[`INPUT_${name.toUpperCase().replace(/-/g, "_")}`]).toBe(`\${{ inputs.${name} }}`);
    }
  });

  it("never expands an expression inside a shell script", () => {
    for (const step of load().runs.steps) expect(step.run ?? "").not.toContain("${{");
  });
});
