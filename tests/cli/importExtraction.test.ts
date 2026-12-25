import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/infrastructure/cli/cli.js";
import { extractImportsFromSource } from "../../src/infrastructure/cli/snapshotCollector.js";

/** Compact "line kind specifier" view of the extracted imports. */
function extract(source: string): string[] {
  return extractImportsFromSource("src/domain/a.ts", "typescript", source).map(
    (i) => `${i.line} ${i.kind} ${i.targetSpecifier}`
  );
}

describe("static imports", () => {
  it("finds an import whose names span several lines, at the line it starts on", () => {
    expect(extract('\nimport {\n  readFileSync, // sync\n  writeFileSync\n} from "node:fs";')).toEqual([
      "2 esm node:fs"
    ]);
  });

  it("finds multi-line re-exports and type-only imports", () => {
    expect(
      extract('export {\n  a\n} from "./a.js";\nexport * as b\n  from "./b.js";\nimport type {\n  C\n} from "./c.js";')
    ).toEqual(["1 esm ./a.js", "4 esm ./b.js", "6 type-only ./c.js"]);
  });

  it("finds every import on one line", () => {
    expect(extract('import "a"; import b, { c } from "b"; import * as d from "d";')).toEqual([
      "1 esm a",
      "1 esm b",
      "1 esm d"
    ]);
  });

  it("treats a default import named type as a value import", () => {
    expect(extract('import type from "a";\nimport type, { b } from "b";')).toEqual(["1 esm a", "2 esm b"]);
  });

  it("does not join a local export list to the import after it", () => {
    expect(extract('export { a }\nimport b from "b"')).toEqual(["2 esm b"]);
  });

  it("counts CRLF line endings once", () => {
    expect(extract('const a = 1;\r\nimport {\r\n  b\r\n} from "b";\r\nimport "c";')).toEqual([
      "2 esm b",
      "5 esm c"
    ]);
  });
});

describe("dynamic imports and require", () => {
  it("finds dynamic imports, including multi-line and annotated ones", () => {
    expect(
      extract('const a = await import("a");\nconst b = import(\n  /* webpackChunkName: "b" */\n  "b"\n);\nimport(`c`);')
    ).toEqual(["1 dynamic a", "2 dynamic b", "6 dynamic c"]);
  });

  it("finds dynamic imports with import attributes and after a spread", () => {
    expect(extract('import("a.json", { with: { type: "json" } });\n[...import("b")];')).toEqual([
      "1 dynamic a.json",
      "2 dynamic b"
    ]);
  });

  it("marks typeof import() as type-only", () => {
    expect(extract('type Fs = typeof import("node:fs");')).toEqual(["1 type-only node:fs"]);
  });

  it("finds require calls that span lines and import-equals", () => {
    expect(extract('const a = require(\n  "a"\n);\nimport b = require("b");')).toEqual(["1 cjs a", "4 cjs b"]);
  });

  it("finds optional require calls", () => {
    expect(extract('module.require?.("a");')).toEqual(["1 cjs a"]);
  });

  it("finds imports inside template literal expressions", () => {
    expect(extract('const a = `x ${`y ${await import("a")}`} "`;\nimport("b");')).toEqual([
      "1 dynamic a",
      "2 dynamic b"
    ]);
  });

  it("skips computed specifiers, import.meta and methods named import", () => {
    expect(extract('import(name);\nimport("a" + b);\nimport(`./${c}`);\nimport.meta.url;\napi.import("d");')).toEqual([]);
  });
});

describe("text that only looks like an import", () => {
  it("ignores comments, strings and templates", () => {
    expect(
      extract(
        '// import("a")\n/*\nimport b from "b";\n*/\nconst c = "require(\'c\')";\nconst d = `\nimport d from "d";\n`;\nimport "e";'
      )
    ).toEqual(["9 esm e"]);
  });

  it("is not thrown off by quotes and comment markers in regex literals", () => {
    expect(extract('const a = /["`]|[/*]/.test(s);\nconst b = x / 2;\nimport("c");')).toEqual(["3 dynamic c"]);
  });

  it("keeps scanning after JSX text and stray quotes or backticks", () => {
    expect(extract('const a = <p>Don\'t ` stop <br /></p>;\nconst b = require("b");')).toEqual(["2 cjs b"]);
  });
});

describe("CLI scan", () => {
  it("fails a domain file that hides I/O behind multi-line and dynamic imports", async () => {
    const root = mkdtempSync(join(tmpdir(), "guardrail-imports-"));
    try {
      mkdirSync(join(root, "src/domain"), { recursive: true });
      writeFileSync(
        join(root, "src/domain/order.ts"),
        'import {\n  readFileSync\n} from "node:fs";\nexport const db = () => import("pg");\n'
      );
      const output: string[] = [];
      const code = await runCli(["--repo", root, "--ruleset", "ddd-strict"], {
        stdout: (text) => output.push(text),
        stderr: (text) => output.push(text)
      });
      expect(output.join("")).toContain('imports "node:fs"');
      expect(output.join("")).toContain('imports "pg"');
      expect(code).toBe(1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
