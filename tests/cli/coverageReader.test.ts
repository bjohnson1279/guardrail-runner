import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  findCoverageFile,
  parseClover,
  parseIstanbulSummary,
  parseLcov,
  readCoverageFile
} from "../../src/infrastructure/cli/coverageReader.js";

const ISTANBUL = JSON.stringify({
  total: {
    lines: { total: 200, covered: 170, skipped: 0, pct: 85 },
    statements: { total: 220, covered: 176, skipped: 0, pct: 80 },
    functions: { total: 40, covered: 30, skipped: 0, pct: 75 },
    branches: { total: 0, covered: 0, skipped: 0, pct: 100 }
  }
});

const LCOV = [
  "TN:",
  "SF:src/a.ts",
  "FNF:4",
  "FNH:3",
  "LF:100",
  "LH:90",
  "BRF:10",
  "BRH:5",
  "end_of_record",
  "SF:src/b.ts",
  "FNF:6",
  "FNH:6",
  "LF:100",
  "LH:70",
  "BRF:10",
  "BRH:9",
  "end_of_record"
].join("\n");

const CLOVER = `<?xml version="1.0" encoding="UTF-8"?>
<coverage generated="1">
  <project timestamp="1">
    <file name="/app/A.php"><metrics statements="5" coveredstatements="1" methods="1" coveredmethods="0"/></file>
    <metrics files="2" loc="300" ncloc="250" classes="3" methods="20" coveredmethods="15" conditionals="8" coveredconditionals="6" statements="150" coveredstatements="120" elements="170" coveredelements="135"/>
  </project>
</coverage>`;

describe("coverage reader", () => {
  it("reads Istanbul coverage-summary.json and leaves zero-total metrics unset", () => {
    expect(parseIstanbulSummary(ISTANBUL)).toEqual({
      lineCoverage: 85,
      statementCoverage: 80,
      functionCoverage: 75
    });
  });

  it("sums lcov records across files", () => {
    expect(parseLcov(LCOV)).toEqual({ lineCoverage: 80, branchCoverage: 70, functionCoverage: 90 });
  });

  it("reads project-level clover metrics, not per-file metrics", () => {
    expect(parseClover(CLOVER)).toEqual({
      lineCoverage: 80,
      statementCoverage: 80,
      branchCoverage: 75,
      functionCoverage: 75
    });
  });

  it("reads Istanbul-style clover, where project metrics come before files", () => {
    const istanbulClover = `<coverage><project timestamp="1" name="All files">
      <metrics statements="10" coveredstatements="9" conditionals="4" coveredconditionals="2" methods="5" coveredmethods="5"/>
      <package name="src"><metrics statements="3" coveredstatements="0"/><file name="a.ts"><metrics statements="3" coveredstatements="0"/></file></package>
    </project></coverage>`;
    expect(parseClover(istanbulClover)).toEqual({
      lineCoverage: 90,
      statementCoverage: 90,
      branchCoverage: 50,
      functionCoverage: 100
    });
  });

  it("rejects files that are not coverage reports", () => {
    expect(() => parseIstanbulSummary("{}")).toThrow(/total/);
    expect(() => parseLcov("hello")).toThrow(/no records/);
    expect(() => parseClover("<coverage/>")).toThrow(/metrics/);
  });

  it("finds the first default coverage file and detects its format", () => {
    const dir = mkdtempSync(join(tmpdir(), "gr-cov-"));
    expect(findCoverageFile(dir)).toBeUndefined();
    mkdirSync(join(dir, "build/logs"), { recursive: true });
    writeFileSync(join(dir, "build/logs/clover.xml"), CLOVER);
    mkdirSync(join(dir, "coverage"));
    writeFileSync(join(dir, "coverage/lcov.info"), LCOV);

    const found = findCoverageFile(dir);
    expect(found).toBe(join(dir, "coverage/lcov.info"));
    expect(readCoverageFile(found as string).format).toBe("lcov");
  });
});
