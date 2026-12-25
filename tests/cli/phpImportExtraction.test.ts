import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/infrastructure/cli/cli.js";
import { extractImportsFromSource } from "../../src/infrastructure/cli/snapshotCollector.js";

/** Compact "line name" view of the imports extracted from PHP code. */
function extract(code: string): string[] {
  const found = extractImportsFromSource("app/Domain/A.php", "php", code);
  expect(found.every((i) => i.kind === "php-use")).toBe(true);
  return found.map((i) => `${i.line} ${i.targetSpecifier}`);
}

describe("PHP use statements", () => {
  it("finds plain and aliased imports", () => {
    expect(extract("<?php\nuse A\\B;\nuse \\C\\D as E;")).toEqual(["2 A\\B", "3 \\C\\D"]);
  });

  it("expands grouped imports to full names", () => {
    expect(extract("<?php\nuse A\\{B, C as D, E\\F};")).toEqual(["2 A\\B", "2 A\\C", "2 A\\E\\F"]);
  });

  it("finds multi-line groups with comments and a trailing comma, at the line they start on", () => {
    expect(extract("<?php\r\n\r\nuse A\\{\r\n  B, // b\r\n  # c\r\n  C,\r\n};\r\nuse D;")).toEqual([
      "3 A\\B",
      "3 A\\C",
      "8 D"
    ]);
  });

  it("finds comma-separated imports across lines", () => {
    expect(extract("<?php\nuse A\\B,\n    C\\D as E;")).toEqual(["2 A\\B", "2 C\\D"]);
  });

  it("finds function and const imports", () => {
    expect(extract("<?php\nuse function A\\b;\nuse const A\\C;\nuse A\\{function d, const E, F};")).toEqual([
      "2 A\\b",
      "3 A\\C",
      "4 A\\d",
      "4 A\\E",
      "4 A\\F"
    ]);
  });

  it("finds several statements on one line", () => {
    expect(extract("<?php namespace X; use A; use B;")).toEqual(["1 A", "1 B"]);
  });

  it("finds traits used in a class, with or without a conflict block", () => {
    expect(extract("<?php\nclass X {\n  use A\\T;\n  use B, C { B::x insteadof C; }\n}")).toEqual([
      "3 A\\T",
      "4 B",
      "4 C"
    ]);
  });
});

describe("PHP text that only looks like an import", () => {
  it("ignores closure variables and members named use", () => {
    expect(extract("<?php\n$f = function () use ($a) { return $a; };\n$this->use; X::use; $use;")).toEqual([]);
  });

  it("ignores comments, strings, heredocs and text outside PHP tags", () => {
    expect(
      extract(
        [
          "It's HTML; use A;",
          "<?php",
          "/*",
          "use B;",
          "*/",
          "$a = '",
          "use C;",
          "';",
          "$b = <<<SQL",
          "use D; -- it's",
          "  SQL;",
          "// done ?> isn't PHP; use E;",
          "<?php use F;"
        ].join("\n")
      )
    ).toEqual(["13 F"]);
  });

  it("does not treat an attribute as a comment", () => {
    expect(extract("<?php\n#[Pure] function x() {} use A;")).toEqual(["2 A"]);
  });
});

describe("CLI scan of PHP", () => {
  it("fails a domain file that hides a facade inside a grouped use", async () => {
    const root = mkdtempSync(join(tmpdir(), "guardrail-php-"));
    try {
      mkdirSync(join(root, "app/Domain"), { recursive: true });
      writeFileSync(
        join(root, "app/Domain/Order.php"),
        "<?php\nuse Illuminate\\Support\\{\n    Str,\n    Facades\\DB,\n};\n"
      );
      const output: string[] = [];
      const code = await runCli(["--repo", root, "--ruleset", "ddd-strict"], {
        stdout: (text) => output.push(text),
        stderr: (text) => output.push(text)
      });
      expect(output.join("")).toContain('imports "Illuminate\\Support\\Facades\\DB"');
      expect(code).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
