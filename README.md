# guardrail-runner

Deterministic codebase guardrail and policy evaluation engine built with Domain-Driven Design (DDD) and strict Test-Driven Development (TDD).

## Architecture

- **`src/domain/`**: Pure TypeScript domain models, declarative rule packs (`DDD_BOUNDARIES`, `OPENAPI_SCHEMA_DRIFT`, `TEST_COVERAGE_FLOORS`, `OFFSET_ISO_GUARD`), pure evaluators (`ImportBoundaryEvaluator`, `SchemaDriftEvaluator`, `CoverageFloorEvaluator`, `OffsetIsoGuardEvaluator`), `GuardrailEngine`, and pure-TS SHA-256 hashing. Zero I/O, HTTP, DB, or `node:*` imports.
- **`src/application/`**: Zod validation schemas and use cases (`RunGuardrailAuditUseCase`, `DiffGuardrailBaselinesUseCase`, `EvaluateBatchReposUseCase`).
- **`src/index.ts`**: Clean in-process library exports (`runGuardrailAudit`, `diffGuardrailBaselines`, `evaluateBatchRepos`, Zod schemas, types).
- **`src/infrastructure/cli/`**: Local directory/manifest scanner, summary printer, and SARIF 2.1.0 exporter.
- **`src/infrastructure/action/`**: Entry point of the GitHub Action in `action.yml`.
- **`src/infrastructure/http/`**: Fastify + OpenAPI/Swagger (`/docs`) HTTP API under `/api/v1` with RFC 7807 `application/problem+json` error responses (`400` validation, `401` missing or invalid API key, `422` policy/invariant).
- **`src/infrastructure/mcp/`**: Read-only stdio MCP server exposing `list_guardrail_rules`, `audit_repo_snapshot`, and `diff_guardrail_runs` with `readOnlyHint: true` and `destructiveHint: false`.

## Scripts

```bash
npm run typecheck
npm test
npm run build
npm start
```

## Deployment Targets

`guardrail-runner` supports four deployment/usage targets from a single zero-I/O domain core:

1. **Importable TypeScript/ESM Library** (zero HTTP dependencies pulled in):
   ```ts
   import { GuardrailEngine, getBuiltInRuleSet } from "guardrail-runner";
   import { RepoSnapshotSchema } from "guardrail-runner/schemas";
   ```
   The Fastify factory is also available via `import { buildApp } from "guardrail-runner/api"`.

2. **Standalone Node.js Server**:
   ```bash
   npm run build
   GUARDRAIL_API_KEYS="$(openssl rand -hex 32)" HOST=0.0.0.0 PORT=3000 npm start
   ```
   A non-loopback `HOST` requires `GUARDRAIL_API_KEYS` (see [HTTP API Endpoints](#http-api-endpoints)).
   Set `ENABLE_DOCS=false` to disable Swagger UI (`/docs`).

3. **Docker Container**:
   ```bash
   docker build -t guardrail-runner .
   docker run -p 3000:3000 -e GUARDRAIL_API_KEYS="$(openssl rand -hex 32)" guardrail-runner
   ```

4. **AWS Lambda**:
   Deploy the compiled package with handler `dist/lambda.handler` (uses `@fastify/aws-lambda` with `enableDocs: false` and caches the initialized Fastify proxy across warm invocations). Set `GUARDRAIL_API_KEYS` in the function's environment: the handler refuses to start without it.

## CLI Usage

```bash
# Scan a local repository
npx guardrail-runner --repo . --ruleset ddd-strict

# Evaluate a pre-collected snapshot manifest and emit SARIF 2.1.0
npx guardrail-runner --manifest tests/fixtures/violations-polyglot.snapshot.json --sarif

# Version and full option list
npx guardrail-runner --version
npx guardrail-runner --help
```

Exit codes: `0` passed, `1` policy failed, `2` usage or input error. Unknown flags are rejected.

### GitHub Action

```yaml
name: Guardrails
on:
  pull_request:
  push:
    branches: [main]

permissions:
  contents: read

jobs:
  guardrails:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - id: guardrails
        uses: bjohnson1279/guardrail-runner@main # or a release tag or commit SHA
        with:
          ruleset: ddd-strict
```

The step fails when the policy fails, and annotates each finding on the pull request. GitHub shows at most 10 errors and 10 warnings per step as annotations; the log lists every finding. `@main` follows every change to this repo, so pin a commit SHA or a release tag for a stable gate.

| Input | Default | Same as |
| --- | --- | --- |
| `repo` | `.` | `--repo` |
| `ruleset` | `standard` | `--ruleset` |
| `config` | `guardrail.config.json` in `repo`, if present | `--config` |
| `fail-on` | from the policy | `--fail-on` |
| `baseline` | none | `--baseline` |
| `coverage` | searched for in `repo` | `--coverage` |
| `require-coverage` | `false` | `--require-coverage` |
| `openapi` | every spec found in `repo` | `--openapi` |
| `scan-content` | `false` | `--scan-content` |
| `inline-ignores` | `true` | `false` is `--no-inline-ignores` |
| `repo-id` | name of the scanned directory | `--repo-id` |
| `annotations` | `true` | |
| `sarif-file` | a file in the runner's temp directory | |

File inputs are relative to the workspace, not to `repo`. The outputs are `result` (`passed`, `failed` or `error`), `findings` (active findings, without those in the baseline) and `sarif-file`. With `baseline`, the repository ID must match the one in the baseline file, so set `repo-id` if it was recorded in a directory with another name.

To send the findings to code scanning, give the job `security-events: write` and add this step. Private repos need GitHub Code Security for it.

```yaml
      - uses: github/codeql-action/upload-sarif@v4
        if: ${{ !cancelled() && steps.guardrails.outputs.sarif-file != '' }}
        with:
          sarif_file: ${{ steps.guardrails.outputs.sarif-file }}
          category: guardrail-runner
```

The action builds itself from source on each run, so it needs access to the npm registry. It uses the job's Node.js when that is 22.12 or later. Otherwise it sets up Node.js 24, which stays active for the rest of the job.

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
    { "ruleId": "DDD-002", "pathPattern": "src/domain/legacy/**", "reason": "Pending extraction, ticket ARCH-142", "expiresOn": "2027-03-31" }
  ]
}
```

A file whose `rules` is an array is read as a complete `GuardrailRuleSet` instead. `--fail-on <ERROR|WARN|INFO>` overrides `failOnSeverity` for one run.

### Accepting exceptions

**Allowlist entries** in the policy file match on any of `ruleId`, `pathPattern` and `targetSpecifier`, and need a `reason`. With `expiresOn` (`YYYY-MM-DD`), an entry applies through the end of that day in UTC. After that its findings are active again, and each run prints a warning that names the entry. Unknown keys in an entry are rejected, so a misspelled `expiresOn` cannot turn into an exception that never expires.

**Inline ignores** are comments in JavaScript, TypeScript and PHP files. They need at least one rule ID and a reason after `--`:

```ts
// guardrail-ignore-next-line DDD-001 -- Boot loader, runs before the container exists
import { readFileSync } from "node:fs";

import { db } from "../infrastructure/db.js"; // guardrail-ignore-line DDD-002 -- ARCH-142

// guardrail-ignore-file DDD-001, DDD-002 -- Generated by tools/codegen
```

The line is the one the finding reports, which for a multi-line import is its first. Use `guardrail-ignore-file` or an allowlist entry for findings without a line (`SCHEMA-003`), and an allowlist entry for findings in an OpenAPI file (`SCHEMA-002`) or on coverage. A directive without a rule ID or reason is not applied, and is listed in a warning.

Both kinds count as `Suppressed` in the summary, and the JSON report's `auditTrail` records each one with its reason. Pass `--no-inline-ignores` to report inline-ignored findings anyway, for example when the policy must not be overridden from the code it checks.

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

| Endpoint | Needs a key |
| --- | --- |
| `GET /docs` (Swagger UI) and `GET /docs/json` (OpenAPI 3.1) | no |
| `GET /api/v1/health` | no |
| `GET /api/v1/rulesets` | yes |
| `POST /api/v1/audits/run` | yes |
| `POST /api/v1/audits/batch` | yes |
| `POST /api/v1/audits/diff` | yes |

```bash
export GUARDRAIL_API_KEYS="$(openssl rand -hex 32)"
HOST=0.0.0.0 PORT=3000 npx -p guardrail-runner guardrail-runner-http

curl -H "Authorization: Bearer $GUARDRAIL_API_KEYS" http://localhost:3000/api/v1/rulesets
```

`GUARDRAIL_API_KEYS` holds one or more comma-separated keys of at least 32 characters. To rotate a key, add the new one, move the clients over, then remove the old one; each change needs a restart. The log identifies a key by the first 8 hex digits of its SHA-256 digest. Every key has the same access, and the server speaks plain HTTP, so put a TLS proxy in front of it on an untrusted network.

Without `GUARDRAIL_API_KEYS` the API needs no key, and only starts on a loopback host (the default, `127.0.0.1`).

Request bodies are limited to 1 MiB. Unknown top-level keys in a request are rejected, so a misspelled `ruleSetId` cannot audit against the default ruleset. The library functions apply the same check.

See [GUARDRAIL_NOTES.md](./GUARDRAIL_NOTES.md) for rule-pack assumptions and SARIF 2.1.0 limitations.

## Releasing

Once, to set up npm:

1. Publish the first version by hand, since npm only accepts a trusted publisher for a package that exists: `npm login`, then `npm publish`.
2. In the package's settings on npmjs.com, add a GitHub Actions trusted publisher for `bjohnson1279/guardrail-runner` and the workflow `release.yml`, with staged publishing allowed. No npm token is stored in GitHub.

For each later version:

1. Run `npm version <patch|minor|major> --no-git-tag-version` and merge the change.
2. Publish a GitHub release tagged `v<version>`. `release.yml` tests the package and stages it on npm.
3. Approve the staged version on npmjs.com, or with `npm stage approve <stage-id>`.

## License

[MIT](./LICENSE)
