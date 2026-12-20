import type {
  GuardrailFinding,
  GuardrailRule,
  OpenApiRouteSpec,
  RepoSnapshot
} from "../types.js";
import { normalizeRepoPath } from "../utils/pathMatch.js";
import { canonicalJson, sha256Hex } from "../utils/sha256.js";

function normalizeRoutePath(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/\/+$/, "") || "/";
  // Treat Express/Fastify `:param` and OpenAPI `{param}` as equivalent parameter tokens
  return trimmed.replace(/:([A-Za-z0-9_]+)/g, "{$1}");
}

function routeKey(route: OpenApiRouteSpec): string {
  return `${route.method.toUpperCase()} ${normalizeRoutePath(route.path)}`;
}

export class SchemaDriftEvaluator {
  public evaluate(snapshot: RepoSnapshot, rules: readonly GuardrailRule[]): GuardrailFinding[] {
    const ruleMap = new Map<string, GuardrailRule>();
    for (const r of rules) {
      if (r.pack === "OPENAPI_SCHEMA_DRIFT" && r.enabled) {
        ruleMap.set(r.id, r);
      }
    }
    if (ruleMap.size === 0) {
      return [];
    }

    const openApiArtifacts = snapshot.artifacts.filter(
      (a): a is Extract<RepoSnapshot["artifacts"][number], { kind: "openapi_spec" }> =>
        a.kind === "openapi_spec"
    );
    const codeRouteArtifacts = snapshot.artifacts.filter(
      (a): a is Extract<RepoSnapshot["artifacts"][number], { kind: "code_routes" }> =>
        a.kind === "code_routes"
    );
    const zodArtifacts = snapshot.artifacts.filter(
      (a): a is Extract<RepoSnapshot["artifacts"][number], { kind: "zod_schema" }> =>
        a.kind === "zod_schema"
    );

    if (openApiArtifacts.length === 0) {
      return [];
    }

    const findings: GuardrailFinding[] = [];

    const openApiRoutes = new Map<string, { spec: OpenApiRouteSpec; filePath: string }>();
    const openApiSchemas = new Map<string, { fields: Set<string>; filePath: string }>();

    for (const oa of openApiArtifacts) {
      const oaPath = normalizeRepoPath(oa.path);
      for (const route of oa.routes) {
        openApiRoutes.set(routeKey(route), { spec: route, filePath: oaPath });
      }
      if (oa.schemas) {
        for (const [schemaName, fields] of Object.entries(oa.schemas)) {
          openApiSchemas.set(schemaName, {
            fields: new Set(fields),
            filePath: oaPath
          });
        }
      }
    }

    const codeRoutes = new Map<string, { spec: OpenApiRouteSpec; filePath: string }>();
    for (const cr of codeRouteArtifacts) {
      const crPath = normalizeRepoPath(cr.path);
      for (const route of cr.routes) {
        codeRoutes.set(routeKey(route), { spec: route, filePath: crPath });
      }
    }

    // SCHEMA-001: Code routes missing from OpenAPI
    const missingInOpenApiRule = ruleMap.get("SCHEMA-001");
    if (missingInOpenApiRule && codeRoutes.size > 0) {
      for (const [key, entry] of codeRoutes.entries()) {
        if (!openApiRoutes.has(key)) {
          const findingId = sha256Hex(
            canonicalJson({
              ruleId: missingInOpenApiRule.id,
              filePath: entry.filePath,
              symbol: key
            })
          ).slice(0, 16);

          findings.push({
            findingId,
            ruleId: missingInOpenApiRule.id,
            pack: "OPENAPI_SCHEMA_DRIFT",
            severity: missingInOpenApiRule.severity,
            message: `Implemented route "${key}" in "${entry.filePath}" is missing from the OpenAPI specification.`,
            filePath: entry.filePath,
            symbol: key,
            remediation: "Document the route in the OpenAPI specification or remove the stale handler.",
            metadata: { route: key }
          });
        }
      }
    }

    // SCHEMA-002: OpenAPI routes missing from code
    const missingInCodeRule = ruleMap.get("SCHEMA-002");
    if (missingInCodeRule && codeRoutes.size > 0) {
      for (const [key, entry] of openApiRoutes.entries()) {
        if (!codeRoutes.has(key)) {
          const findingId = sha256Hex(
            canonicalJson({
              ruleId: missingInCodeRule.id,
              filePath: entry.filePath,
              symbol: key
            })
          ).slice(0, 16);

          findings.push({
            findingId,
            ruleId: missingInCodeRule.id,
            pack: "OPENAPI_SCHEMA_DRIFT",
            severity: missingInCodeRule.severity,
            message: `OpenAPI route "${key}" declared in "${entry.filePath}" has no matching code route implementation.`,
            filePath: entry.filePath,
            symbol: key,
            remediation: "Implement the documented route or remove the obsolete OpenAPI path entry.",
            metadata: { route: key }
          });
        }
      }
    }

    // SCHEMA-003: Zod schema field drift vs OpenAPI schemas
    const schemaDriftRule = ruleMap.get("SCHEMA-003");
    if (schemaDriftRule && zodArtifacts.length > 0) {
      for (const zodSchema of zodArtifacts) {
        const zodPath = normalizeRepoPath(zodSchema.path);
        const oaSchema = openApiSchemas.get(zodSchema.name);
        if (!oaSchema) {
          const findingId = sha256Hex(
            canonicalJson({
              ruleId: schemaDriftRule.id,
              filePath: zodPath,
              symbol: zodSchema.name,
              reason: "missing_openapi_schema"
            })
          ).slice(0, 16);

          findings.push({
            findingId,
            ruleId: schemaDriftRule.id,
            pack: "OPENAPI_SCHEMA_DRIFT",
            severity: schemaDriftRule.severity,
            message: `Zod schema "${zodSchema.name}" in "${zodPath}" is not defined in OpenAPI components.schemas.`,
            filePath: zodPath,
            symbol: zodSchema.name,
            remediation: "Export or synchronize the schema definition into the OpenAPI specification.",
            metadata: { schemaName: zodSchema.name }
          });
          continue;
        }

        const zodFields = new Set(zodSchema.fields);
        const extraInZod = [...zodFields].filter((f) => !oaSchema.fields.has(f)).sort();
        const missingInZod = [...oaSchema.fields].filter((f) => !zodFields.has(f)).sort();

        if (extraInZod.length > 0 || missingInZod.length > 0) {
          const findingId = sha256Hex(
            canonicalJson({
              ruleId: schemaDriftRule.id,
              filePath: zodPath,
              symbol: zodSchema.name,
              extraInZod,
              missingInZod
            })
          ).slice(0, 16);

          const parts: string[] = [];
          if (extraInZod.length > 0) {
            parts.push(`undocumented in OpenAPI: [${extraInZod.join(", ")}]`);
          }
          if (missingInZod.length > 0) {
            parts.push(`missing from Zod: [${missingInZod.join(", ")}]`);
          }

          findings.push({
            findingId,
            ruleId: schemaDriftRule.id,
            pack: "OPENAPI_SCHEMA_DRIFT",
            severity: schemaDriftRule.severity,
            message: `Schema drift detected for "${zodSchema.name}" (${parts.join("; ")}).`,
            filePath: zodPath,
            symbol: zodSchema.name,
            remediation: "Align Zod validation fields with the OpenAPI schema contract.",
            metadata: {
              schemaName: zodSchema.name,
              extraInZod,
              missingInZod
            }
          });
        }
      }
    }

    return findings;
  }
}
