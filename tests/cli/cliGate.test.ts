import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/infrastructure/cli/cli.js";
import type { SarifLog } from "../../src/infrastructure/cli/sarifFormatter.js";

const COLLECTED_AT = "2026-12-20T12:00:00Z";

function capture(): { io: { stdout: (t: string) => void; stderr: (t: string) => void }; out: () => string; err: () => string } {
  const stdout: string[] = [];
  const stderr: string[] = [];
  return {
    io: { stdout: (t) => stdout.push(t), stderr: (t) => stderr.push(t) },
    out: () => stdout.join(""),
    err: () => stderr.join("")
  };
}

/** A repo whose domain layer imports node:fs (one DDD-001 ERROR). */
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), "gr-cli-"));
  mkdirSync(join(dir, "src/domain"), { recursive: true });
  writeFileSync(join(dir, "src/domain/Ledger.ts"), 'import { readFileSync } from "node:fs";\nexport const x = 1;\n');
  return dir;
}

function writeLcov(dir: string, lh: number): void {
  mkdirSync(join(dir, "coverage"), { recursive: true });
  writeFileSync(join(dir, "coverage/lcov.info"), `SF:src/a.ts\nFNF:10\nFNH:10\nLF:100\nLH:${lh}\nBRF:10\nBRH:10\nend_of_record\n`);
}

const baseArgs = (dir: string): string[] => ["--repo", dir, "--repo-id", "acme/ledger", "--collected-at", COLLECTED_AT];

describe("CLI policy files", () => {
  it("picks up guardrail.config.json at the repo root", async () => {
    const dir = makeRepo();
    writeFileSync(
      join(dir, "guardrail.config.json"),
      JSON.stringify({
        extends: "ddd-strict",
        allowlist: [{ ruleId: "DDD-001", pathPattern: "src/domain/**", reason: "Migrating off fs" }]
      })
    );
    const c = capture();
    const code = await runCli(baseArgs(dir), c.io);
    expect(c.err()).toBe("");
    expect(code).toBe(0);
    expect(c.out()).toContain(`Policy Source: ${join(dir, "guardrail.config.json")}`);
    expect(c.out()).toContain("Suppressed: 1");
  });

  it("uses --config over the default file and --fail-on over the policy", async () => {
    const dir = makeRepo();
    const configPath = join(dir, "strict.json");
    writeFileSync(configPath, JSON.stringify({ extends: "ddd-strict", rules: { "DDD-001": { severity: "WARN" } } }));

    const lenient = capture();
    expect(await runCli([...baseArgs(dir), "--config", configPath], lenient.io)).toBe(0);
    expect(lenient.out()).toContain("[WARN] DDD-001");

    const strict = capture();
    expect(await runCli([...baseArgs(dir), "--config", configPath, "--fail-on", "warn"], strict.io)).toBe(1);
  });

  it("exits 2 with the offending key for an invalid policy", async () => {
    const dir = makeRepo();
    const configPath = join(dir, "bad.json");
    writeFileSync(configPath, JSON.stringify({ failOnSeverty: "WARN" }));
    const c = capture();
    expect(await runCli([...baseArgs(dir), "--config", configPath], c.io)).toBe(2);
    expect(c.err()).toContain("Invalid guardrail policy file");
    expect(c.err()).toContain("failOnSeverty");
  });
});

describe("CLI coverage", () => {
  it("auto-detects coverage/lcov.info and enforces COV floors", async () => {
    const dir = makeRepo();
    writeLcov(dir, 60);
    const c = capture();
    const code = await runCli([...baseArgs(dir), "--ruleset", "quality-gates"], c.io);
    expect(code).toBe(1);
    expect(c.out()).toContain(`Coverage Source: lcov:${join(dir, "coverage/lcov.info")}`);
    expect(c.out()).toContain("COV-001");
  });

  it("passes coverage floors when coverage is high enough", async () => {
    const dir = makeRepo();
    writeLcov(dir, 95);
    const c = capture();
    expect(await runCli([...baseArgs(dir), "--ruleset", "quality-gates"], c.io)).toBe(0);
  });

  it("applies --coverage to a manifest snapshot", async () => {
    const dir = makeRepo();
    writeLcov(dir, 50);
    const c = capture();
    const code = await runCli(
      [
        "--manifest",
        join(process.cwd(), "tests/fixtures/clean-baseline.snapshot.json"),
        "--ruleset",
        "quality-gates",
        "--coverage",
        join(dir, "coverage/lcov.info")
      ],
      c.io
    );
    expect(code).toBe(1);
    expect(c.out()).toContain("COV-001");
  });

  it("fails closed with --require-coverage when no report exists", async () => {
    const dir = makeRepo();
    const c = capture();
    expect(await runCli([...baseArgs(dir), "--ruleset", "quality-gates", "--require-coverage"], c.io)).toBe(2);
    expect(c.err()).toContain("no coverage data was found");

    const skipped = capture();
    expect(await runCli([...baseArgs(dir), "--ruleset", "quality-gates"], skipped.io)).toBe(0);
    expect(skipped.out()).toContain("Coverage Source: none");
  });
});

describe("CLI baseline mode", () => {
  it("passes when only baseline findings remain, even after the line moves", async () => {
    const dir = makeRepo();
    const baselinePath = join(dir, "baseline.json");
    expect(await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--format", "json", "--out", baselinePath], capture().io)).toBe(1);

    // Shift the existing violation down two lines.
    writeFileSync(
      join(dir, "src/domain/Ledger.ts"),
      '// header\n// header\nimport { readFileSync } from "node:fs";\nexport const x = 1;\n'
    );

    const c = capture();
    const code = await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--baseline", baselinePath], c.io);
    expect(c.err()).toBe("");
    expect(code).toBe(0);
    expect(c.out()).toContain("Status: PASSED (against baseline)");
    expect(c.out()).toContain("Baseline: 0 new (ERROR: 0, WARN: 0, INFO: 0), 1 unchanged, 0 resolved");
  });

  it("fails on a new violation and marks SARIF baselineState", async () => {
    const dir = makeRepo();
    const baselinePath = join(dir, "baseline.json");
    await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--format", "json", "--out", baselinePath], capture().io);

    writeFileSync(join(dir, "src/domain/Payments.ts"), 'import axios from "axios";\n');

    const text = capture();
    expect(await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--baseline", baselinePath], text.io)).toBe(1);
    expect(text.out()).toContain("New Findings:");
    expect(text.out()).toContain("src/domain/Payments.ts:1");

    const sarif = capture();
    await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--baseline", baselinePath, "--sarif"], sarif.io);
    const log = JSON.parse(sarif.out()) as SarifLog;
    const states = Object.fromEntries(
      (log.runs[0]?.results ?? []).map((r) => [r.locations[0]?.physicalLocation.artifactLocation.uri, r.baselineState])
    );
    expect(states).toEqual({ "src/domain/Ledger.ts": "unchanged", "src/domain/Payments.ts": "new" });
  });

  it("accepts its own --baseline JSON output as the next baseline", async () => {
    const dir = makeRepo();
    const first = join(dir, "first.json");
    const second = join(dir, "second.json");
    await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--format", "json", "--out", first], capture().io);
    await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--baseline", first, "--format", "json", "--out", second], capture().io);
    expect(JSON.parse(readFileSync(second, "utf8")).passed).toBe(true);

    const c = capture();
    expect(await runCli([...baseArgs(dir), "--ruleset", "ddd-strict", "--baseline", second], c.io)).toBe(0);
  });

  it("exits 2 for a missing or invalid baseline file", async () => {
    const dir = makeRepo();
    const missing = capture();
    expect(await runCli([...baseArgs(dir), "--baseline", join(dir, "nope.json")], missing.io)).toBe(2);
    expect(missing.err()).toContain("Baseline file not found");

    writeFileSync(join(dir, "bad.json"), "{}");
    const bad = capture();
    expect(await runCli([...baseArgs(dir), "--baseline", join(dir, "bad.json")], bad.io)).toBe(2);
    expect(bad.err()).toContain("not a guardrail audit report");
  });
});

describe("CLI arguments", () => {
  it("prints help and exits 0", async () => {
    const c = capture();
    expect(await runCli(["--help"], c.io)).toBe(0);
    expect(c.out()).toContain("--baseline <file>");
  });

  it("rejects unknown flags and missing values", async () => {
    const typo = capture();
    expect(await runCli(["--baseine", "x.json"], typo.io)).toBe(2);
    expect(typo.err()).toContain('Unknown option "--baseine"');

    const missing = capture();
    expect(await runCli(["--config"], missing.io)).toBe(2);
    expect(missing.err()).toContain("needs a value");
  });

  it("uses --commit-sha in the report", async () => {
    const dir = makeRepo();
    const c = capture();
    await runCli([...baseArgs(dir), "--commit-sha", "c".repeat(40), "--format", "json"], c.io);
    expect(JSON.parse(c.out()).commitSha).toBe("c".repeat(40));
  });
});
