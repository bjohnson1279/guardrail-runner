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
```

## HTTP API Endpoints

- `GET /docs` — Swagger UI (`/docs/json` for OpenAPI 3.1 spec)
- `GET /api/v1/health`
- `GET /api/v1/rulesets`
- `POST /api/v1/audits/run`
- `POST /api/v1/audits/batch`
- `POST /api/v1/audits/diff`

See [GUARDRAIL_NOTES.md](./GUARDRAIL_NOTES.md) for rule-pack assumptions and SARIF 2.1.0 limitations.
