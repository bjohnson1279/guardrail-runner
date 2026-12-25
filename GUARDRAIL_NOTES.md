# Guardrail Runner Notes

This document records the architectural assumptions behind each declarative rule pack and the known limitations of SARIF 2.1.0 output.

## Architectural Guarantees

- **Zero I/O inside `src/domain/`**: All domain value objects, evaluators, and SHA-256 hashing (`src/domain/utils/sha256.ts`) are implemented in pure TypeScript with zero `node:*`, filesystem, HTTP, database, or child-process imports.
- **Deterministic IDs & Digests**:
  - `policyDigest` is a 64-character lowercase SHA-256 hex digest of the canonical JSON (recursively sorted keys) of the effective `GuardrailRuleSet`.
  - `findingId` is a 16-character SHA-256 prefix derived from the rule ID, normalized file path, line number (when available), and offending symbol/value.
  - `reportId` is a 64-character SHA-256 hex digest of `{ repoId, commitSha, collectedAt, policyDigest, findings, suppressedFindings }`.
  - Findings are deterministically ordered by `(severityRank DESC, ruleId ASC, filePath ASC, line ASC, findingId ASC)`.

## Rule-Pack Assumptions

### 1. `DDD_BOUNDARIES` (`DDD-001`, `DDD-002`)
- **Domain path detection**: Files are classified as domain-layer modules when their normalized POSIX path matches `src/domain/`, `app/domain/`, `modules/<name>/domain/`, or `packages/<name>/src/domain/` (case-insensitive to cover PHP/Laravel `app/Domain/` and `src/Domain/` conventions).
- **Specifier matching**:
  - `DDD-001` flags direct imports of Node.js I/O/network/process modules (`fs`, `node:fs`, `http`, `child_process`, etc.), common HTTP/DB libraries (`fastify`, `express`, `axios`, `pg`, `prisma`, `typeorm`, etc.), and PHP/Laravel I/O/DB/HTTP namespaces (`Illuminate\Support\Facades\DB`, `Illuminate\Http\*`, `GuzzleHttp\*`, `PDO`, `Doctrine\DBAL\*`, etc.).
  - `DDD-002` flags relative or namespace imports pointing to outer layers (`infrastructure`, `application`, `http`, `controllers`, `adapters`, `App\Infrastructure\*`, `App\Http\*`, etc.).
- **Static extraction caveat (CLI directory mode)**: For TypeScript/JavaScript, the directory scanner tokenizes each file and extracts `import`/`export ... from` (single- or multi-line), `import("...")`, and `require("...")`; text in comments and strings is ignored. A finding points at the line where the statement starts. Computed specifiers (`import(name)`, `` import(`./${x}`) ``) cannot be resolved and are skipped, and re-exported barrel aliases are not followed. For PHP, it extracts every name in a `use` statement (plain, comma-separated, grouped, `function`/`const`, or a trait `use`), expanding `use A\{B, C}` to `A\B` and `A\C`; fully qualified names used inline, such as `\PDO::class`, are not collected. When 100% static precision is required, pre-collect imports via an AST extractor into a JSON manifest.

### 2. `OPENAPI_SCHEMA_DRIFT` (`SCHEMA-001`, `SCHEMA-002`, `SCHEMA-003`)
- **Pre-collected contract artifacts**: Because `src/domain/` performs no YAML/TypeScript AST parsing, callers supply normalized `openapi_spec`, `code_routes`, and `zod_schema` artifacts in `RepoSnapshot.artifacts`. The CLI collects them itself in directory mode (below).
- **Route normalization**: Express/Fastify `:param` segments are normalized to OpenAPI `{param}` syntax and trailing slashes are stripped before comparing `METHOD /path` keys. Parameter names are ignored, because OpenAPI treats `/users/{id}` and `/users/{userId}` as the same path.
- **Schema comparison**: `SCHEMA-003` compares top-level field name sets between named `zod_schema` artifacts and `openapi_spec.schemas[name]`. Nested property types, nullability, and JSON Schema `oneOf`/`anyOf` refinements are intentionally outside the v1 field-set comparison.
- **Static route collection (CLI directory mode)**: sources are tokenized, not type-checked.
  - *Frameworks*: Express, Fastify and Laravel. Decorator-based (NestJS), file-based (Next.js) and other routers are not collected, so a repo that uses only those gets no route findings, and one that mixes them may get false `SCHEMA-002` warnings.
  - *JavaScript/TypeScript*: routers are followed through relative imports, `require`, re-exports, factory functions, functions that receive the app, and `this.x = ...`. Package or `tsconfig` path aliases, `@fastify/autoload`, class fields and routes registered in a loop are not followed.
  - *Laravel*: `routes/api.php` gets the `api` prefix unless `withRouting(apiPrefix: ...)` or a provider sets another. Routes in the `web` middleware group are pages and are left out. `update` resource routes match a documented `PUT` or `PATCH`.
  - *Any-method routes*: `app.all` and `Route::any` match whichever methods are documented for the path, and are reported as `ANY` when none is. `OPTIONS` and `HEAD` handlers are never reported as undocumented. Wildcard and regex paths are ignored.
  - *Server base path*: the path of the first `servers` URL (or `basePath`) is added to the documented routes only when more of them then match the code, since a gateway may add it instead.
  - *Zod*: objects that spread, or that chain a method that changes their fields (`extend`, `pick`, ...), are skipped, as are components that use `oneOf`/`anyOf`.

### 3. `TEST_COVERAGE_FLOORS` (`COV-001`, `COV-002`, `COV-003`)
- Evaluates `snapshot.metrics` (`lineCoverage`, `branchCoverage`, `functionCoverage`) against numeric thresholds in `[0, 100]` (defaults: 80% lines, 70% branches, 80% functions).
- If `snapshot.metrics` is omitted, coverage rules produce zero findings rather than failing closed. The CLI fills `metrics` from Istanbul `coverage-summary.json`, lcov or Clover reports and fails closed with `--require-coverage`.
- **Coverage report mapping**: a metric whose total is `0` (for example, no branches) is left unset rather than reported as 0% or 100%. Clover has no project-level line totals, so statement coverage is used for `lineCoverage`, conditionals for `branchCoverage` and methods for `functionCoverage`.
- Out-of-range thresholds (`< 0` or `> 100`) raise `PolicyInvariantError` (HTTP `422`).

### 4. `OFFSET_ISO_GUARD` (`TIME-001`)
- `RepoSnapshot.collectedAt` is strictly validated to require an explicit UTC designator (`Z`) or numeric offset (`±HH:MM`); offset-less timestamps are rejected with `ValidationError` (HTTP `400`).
- `TIME-001` flags offset-less ISO-8601 timestamps in `timestamp_sample` artifacts and (when `files[].content` is included) inline ISO-8601 datetime literals.

## Suppressions

- **Expiry is deterministic**: `expiresOn` is compared with the UTC date of `RepoSnapshot.collectedAt`, not with the current time, so the same snapshot and policy always give the same report. A stored manifest therefore keeps the exceptions that were live when it was collected.
- **Precedence**: the first allowlist entry that matches and has not expired wins, then the first matching inline ignore. Each expired entry adds one `ALLOWLIST_EXPIRED` record to the audit trail, with the number of active findings it matches.
- **Inline ignores are collected, not parsed in the domain**: the CLI turns comments into `RepoSnapshot.suppressions` (`{ path, line?, ruleIds, reason }`; no `line` means the whole file). HTTP, MCP and manifest callers supply that array themselves; `files[].content` is not searched for ignore comments.
- **Comments only**: a directive must start its comment. Text in strings, templates, heredocs and HTML outside PHP tags is not read.

## Baseline Diffs

- Suppressed findings are not part of a baseline, so when an exception that was live at baseline time expires, its finding is reported as new.

- Findings are first matched by `findingId`. Because `findingId` includes the line number, leftover findings are then paired by `(ruleId, filePath, symbol)` ignoring the line, so code inserted above an existing violation does not report it as resolved + new. If a file gains another violation with the same rule and symbol, the extra one is reported as new.

## SARIF 2.1.0 Output Limitations

- **Single-line regions only**: Findings currently emit `physicalLocation.region.startLine` when a line number is present, without column offsets (`startColumn`/`endColumn`) or code snippets.
- **Synthetic metric locations**: Repository-wide metrics findings (e.g., `COV-001` at `metrics/coverage`) use a logical URI rather than a tracked source file path; some code-scanning UIs (such as GitHub Code Scanning) may group synthetic URIs separately from PR diff annotations.
- **Suppressed findings**: Allowlisted and inline-ignored findings are recorded in `AuditReport.suppressedFindings` and `AuditReport.auditTrail`, but are omitted from `runs[0].results` in SARIF output (rather than emitted with SARIF `suppressions[]`).
- **Rule help URIs**: Built-in rules populate `shortDescription`, `fullDescription`, and `properties.pack`, but do not yet link to per-rule hosted documentation URLs.
