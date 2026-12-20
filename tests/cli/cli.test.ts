import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/infrastructure/cli/cli.js";
import type { SarifLog } from "../../src/infrastructure/cli/sarifFormatter.js";

describe("CLI adapter", () => {
  it("prints a clean summary and exits 0 for a passing manifest", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const manifestPath = resolve(process.cwd(), "tests/fixtures/clean-baseline.snapshot.json");

    const exitCode = await runCli(["--manifest", manifestPath, "--ruleset", "standard"], {
      stdout: (t) => stdout.push(t),
      stderr: (t) => stderr.push(t)
    });

    expect(exitCode).toBe(0);
    expect(stderr.join("")).toBe("");
    const text = stdout.join("");
    expect(text).toContain("Status: PASSED");
    expect(text).toContain("acme/clean-ledger-service");
    expect(text).toContain("Findings: 0");
  });

  it("emits valid SARIF 2.1.0 JSON and exits 1 for a failing manifest", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const manifestPath = resolve(process.cwd(), "tests/fixtures/violations-polyglot.snapshot.json");

    const exitCode = await runCli(["--manifest", manifestPath, "--ruleset", "standard", "--sarif"], {
      stdout: (t) => stdout.push(t),
      stderr: (t) => stderr.push(t)
    });

    expect(exitCode).toBe(1);
    expect(stderr.join("")).toBe("");

    const sarif = JSON.parse(stdout.join("")) as SarifLog;
    expect(sarif.version).toBe("2.1.0");
    expect(sarif.runs).toHaveLength(1);
    expect(sarif.runs[0]?.tool.driver.name).toBe("guardrail-runner");
    expect(sarif.runs[0]?.results.length).toBe(11);
    expect(sarif.runs[0]?.results[0]?.partialFingerprints.guardrailFindingId).toMatch(/^[a-f0-9]{16}$/);
  });

  it("scans a local repository directory cleanly with deterministic collectedAt", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];

    const exitCode = await runCli(
      [
        "--repo",
        process.cwd(),
        "--repo-id",
        "guardrail-runner",
        "--ruleset",
        "ddd-strict",
        "--collected-at",
        "2026-12-20T12:00:00Z",
        "--format",
        "json"
      ],
      {
        stdout: (t) => stdout.push(t),
        stderr: (t) => stderr.push(t)
      }
    );

    expect(exitCode).toBe(0);
    expect(stderr.join("")).toBe("");
    const report = JSON.parse(stdout.join("")) as { summary: { passed: boolean }; repoId: string };
    expect(report.repoId).toBe("guardrail-runner");
    expect(report.summary.passed).toBe(true);
  });

  it("exits 2 on unknown ruleset", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const manifestPath = resolve(process.cwd(), "tests/fixtures/clean-baseline.snapshot.json");

    const exitCode = await runCli(["--manifest", manifestPath, "--ruleset", "unknown-pack"], {
      stdout: (t) => stdout.push(t),
      stderr: (t) => stderr.push(t)
    });

    expect(exitCode).toBe(2);
    expect(stderr.join("")).toContain("Unknown built-in ruleset");
  });
});
