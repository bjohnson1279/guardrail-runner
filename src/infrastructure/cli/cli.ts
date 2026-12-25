import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  AuditReportSchema,
  RunGuardrailAuditUseCase,
  resolvePolicyConfig
} from "../../application/index.js";
import {
  GuardrailEngine,
  getBuiltInRuleSet,
  type AuditDiffReport,
  type AuditReport,
  type GuardrailRuleSet,
  type RepoSnapshot,
  type RulePackId,
  type Severity
} from "../../domain/index.js";
import { VERSION } from "../version.js";
import { findCoverageFile, readCoverageFile } from "./coverageReader.js";
import { readGitHeadSha } from "./gitHead.js";
import { toSarifReport } from "./sarifFormatter.js";
import {
  collectSnapshotFromDirectory,
  loadSnapshotFromManifest
} from "./snapshotCollector.js";

export const DEFAULT_POLICY_FILE = "guardrail.config.json";

const SEVERITY_RANK: Record<Severity, number> = { ERROR: 3, WARN: 2, INFO: 1 };

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
}

export const HELP_TEXT = `Usage: guardrail-runner [options]

Input (one of):
  --repo <dir>             Scan a local directory (default: .)
  --manifest <file>        Evaluate a pre-collected RepoSnapshot JSON file

Policy:
  --ruleset <id>           Built-in ruleset: standard, ddd-strict, api-contract,
                           quality-gates (default: standard). With --config, the
                           ruleset the policy extends unless it sets "extends".
  --config <file>          Policy file. In --repo mode, ${DEFAULT_POLICY_FILE}
                           at the repo root is used when present.
  --fail-on <severity>     Lowest severity that fails the run: ERROR, WARN, INFO
  --no-inline-ignores      Report findings that guardrail-ignore comments cover

Coverage:
  --coverage <file>        Coverage report: Istanbul coverage-summary.json,
                           lcov.info, or clover.xml. In --repo mode, coverage/
                           and build/logs/ are searched when omitted.
  --require-coverage       Exit 2 when coverage rules are active but no
                           coverage data was found (default: rules are skipped)

API contract:
  --openapi <file>         OpenAPI 3 or Swagger 2 file (JSON or YAML) to compare
                           routes with. When omitted, every one found in the
                           --repo directory is used.

Baseline:
  --baseline <file>        JSON report from an earlier run (--format json).
                           Only findings not in the baseline fail the run.

Snapshot metadata:
  --repo-id <id>           Repository ID (default: directory name)
  --commit-sha <sha>       Commit SHA (default: read from .git in --repo mode)
  --collected-at <iso>     Offset-aware timestamp (default: now)
  --scan-content           Include file contents (enables inline TIME-001 checks)

Output:
  --format <fmt>           text (default), json, or sarif
  --sarif                  Same as --format sarif
  --out <file>             Write output to a file instead of stdout
  -h, --help               Show this help
  -v, --version            Print the version

Exit codes: 0 passed, 1 policy failed, 2 usage or input error.
`;

interface CliContext {
  policySource: string;
  coverageSource?: string;
}

function formatFindingLine(f: AuditReport["findings"][number]): string {
  const loc = f.line ? `${f.filePath}:${f.line}` : f.filePath;
  return `  [${f.severity}] ${f.ruleId} (${f.findingId}) ${loc} — ${f.message}`;
}

export function formatTextSummary(
  report: AuditReport,
  context?: CliContext,
  baseline?: { diff: AuditDiffReport; passed: boolean }
): string {
  const passed = baseline ? baseline.passed : report.summary.passed;
  const lines: string[] = [
    `Guardrail Audit Summary (${report.repoId})`,
    `Status: ${passed ? "PASSED" : "FAILED"}${baseline ? " (against baseline)" : ""}`,
    `Report ID: ${report.reportId}`,
    `Policy Digest: ${report.policyDigest}`,
    `RuleSet: ${report.ruleSetId}@${report.ruleSetVersion}`
  ];
  if (context) {
    lines.push(`Policy Source: ${context.policySource}`);
    lines.push(`Coverage Source: ${context.coverageSource ?? "none"}`);
  }
  lines.push(
    `Findings: ${report.summary.totalFindings} (ERROR: ${report.summary.errorCount}, WARN: ${report.summary.warnCount}, INFO: ${report.summary.infoCount}, Suppressed: ${report.summary.suppressedCount})`
  );

  if (baseline) {
    const s = baseline.diff.summary;
    lines.push(
      `Baseline: ${s.newCount} new (ERROR: ${s.newErrorCount}, WARN: ${s.newWarnCount}, INFO: ${s.newInfoCount}), ${s.unchangedCount} unchanged, ${s.resolvedCount} resolved`
    );
    if (baseline.diff.newFindings.length > 0) {
      lines.push("", "New Findings:");
      for (const f of baseline.diff.newFindings) lines.push(formatFindingLine(f));
    }
    if (baseline.diff.resolvedFindings.length > 0) {
      lines.push("", "Resolved Since Baseline:");
      for (const f of baseline.diff.resolvedFindings) lines.push(formatFindingLine(f));
    }
  } else if (report.findings.length > 0) {
    lines.push("", "Active Findings:");
    for (const f of report.findings) lines.push(formatFindingLine(f));
  }

  return `${lines.join("\n")}\n`;
}

export class CliUsageError extends Error {}

interface ParsedArgs {
  help: boolean;
  version: boolean;
  repo?: string;
  manifest?: string;
  ruleSetId?: string;
  config?: string;
  failOn?: Severity;
  coverage?: string;
  requireCoverage: boolean;
  openapi?: string;
  baseline?: string;
  repoId?: string;
  commitSha?: string;
  collectedAt?: string;
  format: "text" | "json" | "sarif";
  out?: string;
  includeContent: boolean;
  inlineIgnores: boolean;
}

const VALUE_FLAGS = new Set([
  "--repo",
  "--manifest",
  "--ruleset",
  "--config",
  "--fail-on",
  "--coverage",
  "--openapi",
  "--baseline",
  "--repo-id",
  "--commit-sha",
  "--collected-at",
  "--format",
  "--out"
]);

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const parsed: ParsedArgs = {
    help: false,
    version: false,
    format: "text",
    includeContent: false,
    inlineIgnores: true,
    requireCoverage: false
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "-h" || arg === "--help") {
      parsed.help = true;
      continue;
    }
    if (arg === "-v" || arg === "--version") {
      parsed.version = true;
      continue;
    }
    if (arg === "--sarif") {
      parsed.format = "sarif";
      continue;
    }
    if (arg === "--scan-content") {
      parsed.includeContent = true;
      continue;
    }
    if (arg === "--no-inline-ignores") {
      parsed.inlineIgnores = false;
      continue;
    }
    if (arg === "--require-coverage") {
      parsed.requireCoverage = true;
      continue;
    }
    if (!VALUE_FLAGS.has(arg)) {
      throw new CliUsageError(`Unknown option "${arg}". Run with --help for usage.`);
    }
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      throw new CliUsageError(`Option ${arg} needs a value.`);
    }
    i++;

    switch (arg) {
      case "--repo":
        parsed.repo = value;
        break;
      case "--manifest":
        parsed.manifest = value;
        break;
      case "--ruleset":
        parsed.ruleSetId = value;
        break;
      case "--config":
        parsed.config = value;
        break;
      case "--fail-on": {
        const sev = value.toUpperCase();
        if (sev !== "ERROR" && sev !== "WARN" && sev !== "INFO") {
          throw new CliUsageError(`--fail-on must be ERROR, WARN or INFO (got "${value}").`);
        }
        parsed.failOn = sev;
        break;
      }
      case "--coverage":
        parsed.coverage = value;
        break;
      case "--openapi":
        parsed.openapi = value;
        break;
      case "--baseline":
        parsed.baseline = value;
        break;
      case "--repo-id":
        parsed.repoId = value;
        break;
      case "--commit-sha":
        parsed.commitSha = value;
        break;
      case "--collected-at":
        parsed.collectedAt = value;
        break;
      case "--format":
        if (value !== "text" && value !== "json" && value !== "sarif") {
          throw new CliUsageError(`--format must be text, json or sarif (got "${value}").`);
        }
        parsed.format = value;
        break;
      case "--out":
        parsed.out = value;
        break;
    }
  }

  if (parsed.repo && parsed.manifest) {
    throw new CliUsageError("Use either --repo or --manifest, not both.");
  }
  if (parsed.openapi && parsed.manifest) {
    throw new CliUsageError("--openapi needs --repo; a manifest already holds its artifacts.");
  }
  return parsed;
}

function readJsonFile(filePath: string, label: string): unknown {
  if (!existsSync(filePath)) {
    throw new CliUsageError(`${label} file not found: ${filePath}`);
  }
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as unknown;
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new CliUsageError(`${label} file is not valid JSON (${filePath}): ${reason}`);
  }
}

function loadRuleSet(args: ParsedArgs, repoRoot?: string): { ruleSet: GuardrailRuleSet; source: string } {
  let configPath = args.config ? resolve(args.config) : undefined;
  if (!configPath && repoRoot) {
    const candidate = join(repoRoot, DEFAULT_POLICY_FILE);
    if (existsSync(candidate)) configPath = candidate;
  }

  let ruleSet: GuardrailRuleSet;
  let source: string;
  if (configPath) {
    ruleSet = resolvePolicyConfig(readJsonFile(configPath, "Policy"), args.ruleSetId ?? "standard");
    source = configPath;
  } else {
    ruleSet = getBuiltInRuleSet(args.ruleSetId ?? "standard");
    source = `built-in:${ruleSet.id}`;
  }

  if (args.failOn) {
    ruleSet = { ...ruleSet, failOnSeverity: args.failOn };
  }
  return { ruleSet, source };
}

function packActive(ruleSet: GuardrailRuleSet, pack: RulePackId): boolean {
  return ruleSet.packs.includes(pack) && ruleSet.rules.some((r) => r.pack === pack && r.enabled);
}

function loadBaseline(filePath: string): AuditReport {
  const raw = readJsonFile(filePath, "Baseline");
  // Accept either a bare report or the { report, baselineDiff } envelope this CLI
  // writes with --format json --baseline, so a run's output can seed the next.
  const candidate =
    raw && typeof raw === "object" && "report" in raw ? (raw as { report: unknown }).report : raw;
  const parsed = AuditReportSchema.safeParse(candidate);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new CliUsageError(
      `Baseline file is not a guardrail audit report (${filePath})${first ? `: ${first.path.join(".")} ${first.message}` : ""}.`
    );
  }
  return parsed.data;
}

export async function runCli(
  argv: readonly string[],
  io: CliIo = {
    stdout: (t) => process.stdout.write(t),
    stderr: (t) => process.stderr.write(t)
  }
): Promise<number> {
  try {
    const args = parseArgs(argv);
    if (args.help) {
      io.stdout(HELP_TEXT);
      return 0;
    }
    if (args.version) {
      io.stdout(`${VERSION}\n`);
      return 0;
    }

    const warn = (message: string): void => io.stderr(`guardrail-runner warning: ${message}\n`);
    const repoRoot = args.manifest ? undefined : resolve(args.repo ?? ".");
    const { ruleSet, source: policySource } = loadRuleSet(args, repoRoot);

    let snapshot: RepoSnapshot;
    if (args.manifest) {
      snapshot = loadSnapshotFromManifest(resolve(args.manifest));
      if (args.commitSha) snapshot = { ...snapshot, commitSha: args.commitSha };
    } else {
      const root = repoRoot ?? resolve(".");
      snapshot = collectSnapshotFromDirectory(root, {
        repoId: args.repoId,
        commitSha: args.commitSha ?? readGitHeadSha(root),
        collectedAt: args.collectedAt,
        includeContent: args.includeContent,
        collectContract: packActive(ruleSet, "OPENAPI_SCHEMA_DRIFT"),
        openApiFile: args.openapi,
        onWarning: warn
      });
    }

    const coveragePath = args.coverage
      ? resolve(args.coverage)
      : repoRoot
        ? findCoverageFile(repoRoot)
        : undefined;
    let coverageSource: string | undefined;
    if (coveragePath) {
      if (!existsSync(coveragePath)) {
        throw new CliUsageError(`Coverage file not found: ${coveragePath}`);
      }
      const coverage = readCoverageFile(coveragePath);
      snapshot = { ...snapshot, metrics: { ...snapshot.metrics, ...coverage.metrics } };
      coverageSource = `${coverage.format}:${coveragePath}`;
    } else if (snapshot.metrics) {
      coverageSource = "manifest";
    }

    if (args.requireCoverage && packActive(ruleSet, "TEST_COVERAGE_FLOORS") && !snapshot.metrics) {
      throw new CliUsageError(
        "Coverage rules are active but no coverage data was found. Pass --coverage <file> or generate coverage/coverage-summary.json, coverage/lcov.info or clover.xml first."
      );
    }

    if (!args.inlineIgnores) snapshot = { ...snapshot, suppressions: [] };

    const report = new RunGuardrailAuditUseCase().execute({ snapshot, ruleSet });
    for (const entry of report.auditTrail) {
      if (entry.phase === "ALLOWLIST_EXPIRED") warn(entry.detail);
    }

    let baseline: { diff: AuditDiffReport; passed: boolean } | undefined;
    if (args.baseline) {
      const baselineReport = loadBaseline(resolve(args.baseline));
      const diff = new GuardrailEngine().diff(baselineReport, report);
      const threshold = SEVERITY_RANK[ruleSet.failOnSeverity ?? "ERROR"];
      const passed = !diff.newFindings.some((f) => SEVERITY_RANK[f.severity] >= threshold);
      baseline = { diff, passed };
    }

    let output: string;
    if (args.format === "sarif") {
      output = `${JSON.stringify(toSarifReport(report, ruleSet, baseline?.diff), null, 2)}\n`;
    } else if (args.format === "json") {
      const payload = baseline
        ? { passed: baseline.passed, report, baselineDiff: baseline.diff }
        : report;
      output = `${JSON.stringify(payload, null, 2)}\n`;
    } else {
      output = formatTextSummary(report, { policySource, coverageSource }, baseline);
    }

    if (args.out) {
      writeFileSync(resolve(args.out), output, "utf8");
    } else {
      io.stdout(output);
    }

    const passed = baseline ? baseline.passed : report.summary.passed;
    return passed ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const details =
      err && typeof err === "object" && "details" in err && (err as { details?: unknown }).details
        ? ` ${JSON.stringify((err as { details: unknown }).details)}`
        : "";
    io.stderr(`guardrail-runner error: ${message}${details}\n`);
    return 2;
  }
}
