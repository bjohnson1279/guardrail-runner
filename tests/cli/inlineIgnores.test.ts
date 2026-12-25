import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { InlineSuppression } from "../../src/domain/index.js";
import { runCli } from "../../src/infrastructure/cli/cli.js";
import { collectSnapshotFromDirectory } from "../../src/infrastructure/cli/snapshotCollector.js";

function makeRepo(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "gr-ignore-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
  return dir;
}

function collect(source: string, path = "src/a.ts"): { found: InlineSuppression[]; warnings: string[] } {
  const warnings: string[] = [];
  const snapshot = collectSnapshotFromDirectory(makeRepo({ [path]: source }), {
    onWarning: (message) => warnings.push(message)
  });
  return { found: snapshot.suppressions ?? [], warnings };
}

async function run(dir: string, ...extra: string[]): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const args = ["--repo", dir, "--ruleset", "ddd-strict", "--collected-at", "2026-12-20T12:00:00Z", ...extra];
  const code = await runCli(args, { stdout: (t) => (out += t), stderr: (t) => (err += t) });
  return { code, out, err };
}

describe("inline ignore collection", () => {
  it.each([
    ["the same line", 'import "fs"; // guardrail-ignore-line DDD-001 -- Boot loader', 1],
    ["the next line", '\n// guardrail-ignore-next-line DDD-001 -- Boot loader\nimport "fs";', 3],
    ["the whole file", "\n// guardrail-ignore-file DDD-001 -- Boot loader", undefined],
    ["the line after a block comment", "/*\n * guardrail-ignore-next-line DDD-001\n * -- Boot loader\n */\nimport 'fs';", 5]
  ])("covers %s", (_, source, line) => {
    const { found, warnings } = collect(source);
    expect(found).toEqual([{ path: "src/a.ts", line, ruleIds: ["DDD-001"], reason: "Boot loader" }]);
    expect(warnings).toEqual([]);
  });

  it("reads several rule IDs and keeps later dashes in the reason", () => {
    const { found } = collect("// guardrail-ignore-file DDD-001, TIME-001 -- see ARCH-142 -- until Q2\r\n");
    expect(found[0]).toMatchObject({ ruleIds: ["DDD-001", "TIME-001"], reason: "see ARCH-142 -- until Q2" });
  });

  it.each(["// ", "# ", "/** "])("reads PHP %scomments", (open) => {
    const close = open.startsWith("/*") ? " */" : "";
    const source = `<p>// guardrail-ignore-file DDD-002 -- html</p>\n<?php\n${open}guardrail-ignore-next-line DDD-001 -- Legacy${close}\nuse PDO;\n`;
    expect(collect(source, "app/a.php").found).toEqual([
      { path: "app/a.php", line: 4, ruleIds: ["DDD-001"], reason: "Legacy" }
    ]);
  });

  it("ignores directives in strings, templates and the middle of a comment", () => {
    const source = [
      'const a = "// guardrail-ignore-file DDD-001 -- x";',
      "const b = `\n// guardrail-ignore-file DDD-001 -- x\n`;",
      "// Use guardrail-ignore-file DDD-001 -- x"
    ].join("\n");
    expect(collect(source)).toEqual({ found: [], warnings: [] });
  });

  it("reads a comment once when an unclosed backtick makes the scanner start over", () => {
    const source = "const a = <p>`${ /* guardrail-ignore-file DDD-001 -- x */ 1 }</p>;";
    expect(collect(source).found).toHaveLength(1);
  });

  it.each([
    ["no reason", "guardrail-ignore-line DDD-001", "reason"],
    ["an empty reason", "guardrail-ignore-line DDD-001 -- ", "reason"],
    ["no rule ID", "guardrail-ignore-line -- because", "rule ID"],
    ["an unknown rule ID", "guardrail-ignore-line DDD-01 -- because", "DDD-01"],
    ["an unknown scope", "guardrail-ignore DDD-001 -- because", "guardrail-ignore-line"]
  ])("warns about and does not apply a directive with %s", (_, comment, expected) => {
    const { found, warnings } = collect(`\n// ${comment}`);
    expect(found).toEqual([]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("src/a.ts:2");
    expect(warnings[0]).toContain(expected);
  });
});

describe("CLI suppressions", () => {
  const ignored = { "src/domain/A.ts": '// guardrail-ignore-next-line DDD-001 -- Boot loader\nimport "node:fs";\n' };

  it("passes when the only finding is ignored inline", async () => {
    const { code, out, err } = await run(makeRepo(ignored));
    expect(err).toBe("");
    expect(out).toContain("Suppressed: 1");
    expect(code).toBe(0);
  });

  it("reports the finding with --no-inline-ignores", async () => {
    const { code, out } = await run(makeRepo(ignored), "--no-inline-ignores");
    expect(out).toContain("Suppressed: 0");
    expect(code).toBe(1);
  });

  it("fails and warns once an allowlist entry has expired", async () => {
    const policy = (expiresOn: string): string =>
      JSON.stringify({ allowlist: [{ ruleId: "DDD-001", reason: "ARCH-142", expiresOn }] });
    const files = { "src/domain/A.ts": 'import "node:fs";\n' };

    const live = await run(makeRepo({ ...files, "guardrail.config.json": policy("2026-12-20") }));
    expect(live).toMatchObject({ code: 0, err: "" });

    const expired = await run(makeRepo({ ...files, "guardrail.config.json": policy("2026-12-19") }));
    expect(expired.code).toBe(1);
    expect(expired.err).toContain("warning: Allowlist entry");
    expect(expired.err).toContain("expired on 2026-12-19");
  });
});
