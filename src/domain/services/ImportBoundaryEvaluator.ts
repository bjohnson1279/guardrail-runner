import type { GuardrailFinding, GuardrailRule, RepoImport, RepoSnapshot } from "../types.js";
import { normalizeRepoPath } from "../utils/pathMatch.js";
import { canonicalJson, sha256Hex } from "../utils/sha256.js";

const DOMAIN_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)src\/domain\//i,
  /(?:^|\/)app\/domain\//i,
  /(?:^|\/)modules\/[^/]+\/domain\//i,
  /(?:^|\/)packages\/[^/]+\/src\/domain\//i
];

const FORBIDDEN_IO_JS_MODULES = new Set([
  "fs",
  "fs/promises",
  "node:fs",
  "node:fs/promises",
  "http",
  "node:http",
  "http2",
  "node:http2",
  "https",
  "node:https",
  "net",
  "node:net",
  "tls",
  "node:tls",
  "dgram",
  "node:dgram",
  "dns",
  "node:dns",
  "child_process",
  "node:child_process",
  "worker_threads",
  "node:worker_threads",
  "fastify",
  "express",
  "koa",
  "hono",
  "@nestjs/common",
  "@nestjs/core",
  "axios",
  "got",
  "undici",
  "node-fetch",
  "pg",
  "mysql",
  "mysql2",
  "sqlite3",
  "better-sqlite3",
  "mongodb",
  "mongoose",
  "ioredis",
  "redis",
  "prisma",
  "@prisma/client",
  "typeorm",
  "sequelize",
  "drizzle-orm",
  "knex"
]);

const FORBIDDEN_IO_PHP_PREFIXES: readonly string[] = [
  "Illuminate\\Http\\",
  "Illuminate\\Support\\Facades\\DB",
  "Illuminate\\Support\\Facades\\Http",
  "Illuminate\\Support\\Facades\\Storage",
  "Illuminate\\Support\\Facades\\File",
  "Illuminate\\Support\\Facades\\Process",
  "Illuminate\\Database\\",
  "GuzzleHttp\\",
  "PDO",
  "Symfony\\Component\\Process\\",
  "Symfony\\Component\\HttpFoundation\\",
  "Symfony\\Component\\HttpClient\\",
  "Doctrine\\DBAL\\",
  "Doctrine\\ORM\\"
];

const FORBIDDEN_OUTER_LAYER_PATTERNS: readonly RegExp[] = [
  /(?:^|\/|\.\.\/)(?:infrastructure|application|http|controllers|presentation|adapters)(?:\/|$)/i,
  /^App\\(?:Infrastructure|Application|Http|Console)\\/i,
  /^Src\\(?:Infrastructure|Application|Http)\\/i
];

export function isDomainLayerPath(rawPath: string): boolean {
  const normalized = normalizeRepoPath(rawPath);
  return DOMAIN_PATH_PATTERNS.some((pattern) => pattern.test(normalized));
}

function classifyImportViolation(imp: RepoImport): {
  ruleId: "DDD-001" | "DDD-002";
  category: string;
} | null {
  const spec = imp.targetSpecifier.trim();
  const normalizedSpec = spec.replace(/^\s*\\/, "");

  // Check JS/TS forbidden I/O, HTTP, DB, child_process packages (exact or subpath)
  const basePackage = normalizedSpec.startsWith("@")
    ? normalizedSpec.split("/").slice(0, 2).join("/")
    : normalizedSpec.split("/")[0] ?? normalizedSpec;

  if (FORBIDDEN_IO_JS_MODULES.has(normalizedSpec) || FORBIDDEN_IO_JS_MODULES.has(basePackage)) {
    return { ruleId: "DDD-001", category: "forbidden runtime/IO/HTTP/DB dependency" };
  }

  // Check PHP/Laravel forbidden I/O, HTTP, DB namespaces
  for (const prefix of FORBIDDEN_IO_PHP_PREFIXES) {
    if (
      normalizedSpec === prefix ||
      normalizedSpec.startsWith(prefix) ||
      (prefix.endsWith("\\") && normalizedSpec === prefix.slice(0, -1))
    ) {
      return { ruleId: "DDD-001", category: "forbidden PHP/Laravel IO/HTTP/DB namespace" };
    }
  }

  // Check outer-layer imports (infrastructure, application, http controllers)
  const targetToCheck = imp.resolvedPath ? normalizeRepoPath(imp.resolvedPath) : normalizedSpec;
  if (
    FORBIDDEN_OUTER_LAYER_PATTERNS.some(
      (re) => re.test(normalizedSpec) || re.test(targetToCheck)
    )
  ) {
    return { ruleId: "DDD-002", category: "outer-layer architectural dependency" };
  }

  return null;
}

export class ImportBoundaryEvaluator {
  public evaluate(snapshot: RepoSnapshot, rules: readonly GuardrailRule[]): GuardrailFinding[] {
    const ruleMap = new Map<string, GuardrailRule>();
    for (const r of rules) {
      if (r.pack === "DDD_BOUNDARIES" && r.enabled) {
        ruleMap.set(r.id, r);
      }
    }
    if (ruleMap.size === 0) {
      return [];
    }

    const findings: GuardrailFinding[] = [];
    for (const imp of snapshot.imports) {
      const filePath = normalizeRepoPath(imp.sourceFile);
      if (!isDomainLayerPath(filePath)) {
        continue;
      }

      const violation = classifyImportViolation(imp);
      if (!violation) {
        continue;
      }

      const rule = ruleMap.get(violation.ruleId);
      if (!rule) {
        continue;
      }

      const findingId = sha256Hex(
        canonicalJson({
          ruleId: rule.id,
          filePath,
          line: imp.line ?? null,
          symbol: imp.targetSpecifier
        })
      ).slice(0, 16);

      findings.push({
        findingId,
        ruleId: rule.id,
        pack: "DDD_BOUNDARIES",
        severity: rule.severity,
        message: `Domain file "${filePath}" imports "${imp.targetSpecifier}" (${violation.category}).`,
        filePath,
        line: imp.line,
        symbol: imp.targetSpecifier,
        remediation:
          rule.id === "DDD-001"
            ? "Remove direct I/O, HTTP, database, or process imports from the domain layer and invert the dependency via a port interface."
            : "Move outer-layer orchestration to src/application/ or src/infrastructure/ and inject abstractions into the domain.",
        metadata: {
          targetSpecifier: imp.targetSpecifier,
          importKind: imp.kind ?? "unknown"
        }
      });
    }

    return findings;
  }
}
