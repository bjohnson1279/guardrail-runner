# guardrail-runner

Deterministic codebase guardrail and policy evaluation engine built with Domain-Driven Design (DDD) and strict Test-Driven Development (TDD).

## Architecture

- **`src/domain/`**: Pure TypeScript domain models, declarative rule packs (`DDD_BOUNDARIES`, `OPENAPI_SCHEMA_DRIFT`, `TEST_COVERAGE_FLOORS`, `OFFSET_ISO_GUARD`), pure evaluators (`ImportBoundaryEvaluator`, `SchemaDriftEvaluator`, `CoverageFloorEvaluator`, `OffsetIsoGuardEvaluator`), `GuardrailEngine`, and pure-TS SHA-256 hashing. Zero I/O, HTTP, DB, or `node:*` imports.
- **`src/application/`**: Zod validation schemas and use cases (`RunGuardrailAuditUseCase`, `DiffGuardrailBaselinesUseCase`, `EvaluateBatchReposUseCase`).
- **`src/index.ts`**: Clean in-process library exports (`runGuardrailAudit`, `diffGuardrailBaselines`, `evaluateBatchRepos`, Zod schemas, types).
- **`src/infrastructure/cli/`**: Local directory/manifest scanner, summary printer, and SARIF 2.1.0 exporter.
- **`src/infrastructure/http/`**: Fastify + OpenAPI/Swagger (`/docs`) HTTP API under `/api/v1` with RFC 7807 `application/problem+json` error responses (`400` validation, `422` policy/invariant).
- **`src/infrastructure/mcp/`**: Read-only stdio MCP server exposing `list_guardrail_rules`, `audit_repo_snapshot`, and `diff_guardrail_runs` with `readOnlyHint: true` and `destructiveHint: false`.

## Scripts

```bash
npm run typecheck
npm test
npm run build
```

## CLI Usage

```bash
# Scan a local repository
npx guardrail-runner --repo . --ruleset ddd-strict

# Evaluate a pre-collected snapshot manifest and emit SARIF 2.1.0
npx guardrail-runner --manifest tests/fixtures/violations-polyglot.snapshot.json --sarif

# Full option list
npx guardrail-runner --help
```

Exit codes: `0` passed, `1` policy failed, `2` usage or input error. Unknown flags are rejected.

### Policy file

In `--repo` mode, `guardrail.config.json` at the repo root is loaded automatically (or pass `--config <file>`). A policy extends a built-in ruleset and overrides only what it names; unknown keys and rule IDs outside the active packs are rejected.

```json
{
  "extends": "standard",
  "failOnSeverity": "ERROR",
  "rules": {
    "COV-001": { "options": { "minLineCoverage": 85 } },
    "SCHEMA-002": { "severity": "INFO" },
    "TIME-001": { "enabled": false }
  },
  "allowlist": [
    { "ruleId": "DDD-002", "pathPattern": "src/domain/legacy/**", "reason": "Pending extraction, ticket ARCH-142" }
  ]
}
```

A file whose `rules` is an array is read as a complete `GuardrailRuleSet` instead. `--fail-on <ERROR|WARN|INFO>` overrides `failOnSeverity` for one run.

### Coverage

`TEST_COVERAGE_FLOORS` reads coverage from `--coverage <file>`, or in `--repo` mode from the first of `coverage/coverage-summary.json`, `coverage/lcov.info`, `coverage/clover.xml`, `build/logs/clover.xml`, `clover.xml`. Istanbul `json-summary` (Vitest, Jest, c8), lcov and Clover (PHPUnit) are supported. Run your tests with coverage first. Without coverage data the coverage rules are skipped; add `--require-coverage` to exit `2` instead.

### OpenAPI drift

In `--repo` mode, `OPENAPI_SCHEMA_DRIFT` compares the code with every OpenAPI 3 or Swagger 2 file (JSON or YAML) in the directory, or only with the one passed as `--openapi <file>`. Use that option when the repo also holds specs of APIs it merely calls. A repo without a spec gets no drift findings.

| Source | Collected |
| --- | --- |
| Express | `app`/`Router` methods, `.route()`, `app.all`, and routers mounted with `use()`, across files |
| Fastify | shorthand methods, `.route({ method, url })`, and plugins registered with a `prefix`, across files |
| Laravel | `routes/api.php` and the route files it, `bootstrap/app.php` or a provider loads: verbs, `match`, `any`, groups, prefixes, resources |
| Zod | `const X = z.object({ ... })` where `X`, or `X` without `Schema`, names an OpenAPI component |

Test, fixture and example files are ignored. A recognized route whose full path cannot be determined, such as one under a prefix read from the environment, is left out and listed in a warning on stderr. See [GUARDRAIL_NOTES.md](./GUARDRAIL_NOTES.md) for the limits.

### Baseline mode

Adopt the gate in an existing repo by failing only on new findings:

```bash
# Once, on main: record today's findings
npx guardrail-runner --repo . --format json --out guardrail-baseline.json

# In CI: fail only on findings not in the baseline
npx guardrail-runner --repo . --baseline guardrail-baseline.json --sarif --out guardrail.sarif
```

A finding counts as unchanged when its ID matches, or when rule, file and symbol match and only the line moved. SARIF results carry `baselineState` (`new` or `unchanged`). The commit SHA is read from `.git` (override with `--commit-sha`).

## HTTP API Endpoints

- `GET /docs` — Swagger UI (`/docs/json` for OpenAPI 3.1 spec)
- `GET /api/v1/health`
- `GET /api/v1/rulesets`
- `POST /api/v1/audits/run`
- `POST /api/v1/audits/batch`
- `POST /api/v1/audits/diff`

See [GUARDRAIL_NOTES.md](./GUARDRAIL_NOTES.md) for rule-pack assumptions and SARIF 2.1.0 limitations.
