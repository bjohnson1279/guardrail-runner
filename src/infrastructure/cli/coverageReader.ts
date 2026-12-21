import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { RepoMetrics } from "../../domain/index.js";

/**
 * Locations checked, in order, when a directory scan is not given `--coverage`.
 * Istanbul/c8/Vitest/Jest write `coverage/`; PHPUnit commonly writes `build/logs/clover.xml`.
 */
export const DEFAULT_COVERAGE_PATHS: readonly string[] = [
  "coverage/coverage-summary.json",
  "coverage/lcov.info",
  "coverage/clover.xml",
  "build/logs/clover.xml",
  "clover.xml"
];

export type CoverageFormat = "istanbul-summary" | "lcov" | "clover";

export interface CoverageReadResult {
  format: CoverageFormat;
  path: string;
  metrics: RepoMetrics;
}

function pct(covered: number, total: number): number | undefined {
  // A total of 0 means "nothing to measure"; leave the metric unset rather than
  // reporting 0% (false failure) or 100% (false confidence).
  if (!Number.isFinite(total) || total <= 0) return undefined;
  return Math.round((covered / total) * 10000) / 100;
}

function compact(metrics: RepoMetrics): RepoMetrics {
  return Object.fromEntries(
    Object.entries(metrics).filter(([, v]) => v !== undefined)
  ) as RepoMetrics;
}

interface IstanbulTotal {
  total?: number;
  covered?: number;
}

export function parseIstanbulSummary(content: string): RepoMetrics {
  const json = JSON.parse(content) as { total?: Record<string, IstanbulTotal | undefined> };
  const total = json.total;
  if (!total || typeof total !== "object") {
    throw new Error('Istanbul coverage summary has no "total" section.');
  }
  const metric = (key: string): number | undefined => {
    const entry = total[key];
    if (!entry || typeof entry.total !== "number" || typeof entry.covered !== "number") {
      return undefined;
    }
    return pct(entry.covered, entry.total);
  };
  return compact({
    lineCoverage: metric("lines"),
    branchCoverage: metric("branches"),
    functionCoverage: metric("functions"),
    statementCoverage: metric("statements")
  });
}

export function parseLcov(content: string): RepoMetrics {
  const sums: Record<string, number> = { LF: 0, LH: 0, BRF: 0, BRH: 0, FNF: 0, FNH: 0 };
  let records = 0;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line === "end_of_record") {
      records++;
      continue;
    }
    const match = /^(LF|LH|BRF|BRH|FNF|FNH):(\d+)$/.exec(line);
    if (match?.[1] && match[2]) {
      sums[match[1]] = (sums[match[1]] ?? 0) + Number(match[2]);
    }
  }
  if (records === 0) {
    throw new Error("lcov file contains no records.");
  }
  return compact({
    lineCoverage: pct(sums.LH ?? 0, sums.LF ?? 0),
    branchCoverage: pct(sums.BRH ?? 0, sums.BRF ?? 0),
    functionCoverage: pct(sums.FNH ?? 0, sums.FNF ?? 0)
  });
}

/**
 * Clover (PHPUnit, Istanbul `clover` reporter) has no line totals at project
 * level, so statement coverage is used as line coverage, conditionals as
 * branches and methods as functions.
 */
export function parseClover(content: string): RepoMetrics {
  // PHPUnit puts project metrics after its <file>/<package> blocks and Istanbul
  // puts them before, so drop the nested blocks and take what is left.
  const project = /<project\b[^>]*>([\s\S]*)<\/project>/.exec(content)?.[1] ?? "";
  const projectOnly = project
    .replace(/<package\b[\s\S]*?<\/package>/g, "")
    .replace(/<file\b[\s\S]*?<\/file>/g, "");
  const attrs = /<metrics\b([^>]*?)\/?>/.exec(projectOnly)?.[1];
  if (!attrs) {
    throw new Error("Clover file has no project-level <metrics> element.");
  }
  const attr = (name: string): number => {
    const m = new RegExp(`\\b${name}="(\\d+)"`).exec(attrs);
    return m?.[1] ? Number(m[1]) : 0;
  };
  const statements = pct(attr("coveredstatements"), attr("statements"));
  return compact({
    lineCoverage: statements,
    statementCoverage: statements,
    branchCoverage: pct(attr("coveredconditionals"), attr("conditionals")),
    functionCoverage: pct(attr("coveredmethods"), attr("methods"))
  });
}

export function detectCoverageFormat(filePath: string, content: string): CoverageFormat {
  const name = basename(filePath).toLowerCase();
  if (name.endsWith(".json")) return "istanbul-summary";
  if (name.endsWith(".xml")) return "clover";
  if (name.endsWith(".info") || name.endsWith(".lcov")) return "lcov";
  const trimmed = content.trimStart();
  if (trimmed.startsWith("{")) return "istanbul-summary";
  if (trimmed.startsWith("<")) return "clover";
  return "lcov";
}

export function readCoverageFile(filePath: string): CoverageReadResult {
  const content = readFileSync(filePath, "utf8");
  const format = detectCoverageFormat(filePath, content);
  let metrics: RepoMetrics;
  try {
    metrics =
      format === "istanbul-summary"
        ? parseIstanbulSummary(content)
        : format === "clover"
          ? parseClover(content)
          : parseLcov(content);
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not read ${format} coverage report "${filePath}": ${reason}`);
  }
  return { format, path: filePath, metrics };
}

/** Returns the first coverage report found under `rootDir`, or undefined. */
export function findCoverageFile(rootDir: string): string | undefined {
  for (const candidate of DEFAULT_COVERAGE_PATHS) {
    const full = join(rootDir, candidate);
    if (existsSync(full)) return full;
  }
  return undefined;
}
