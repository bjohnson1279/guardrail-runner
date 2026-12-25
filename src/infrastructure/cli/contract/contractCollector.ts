import { existsSync } from "node:fs";
import { relative, resolve } from "node:path";
import { routeMatchKey, type OpenApiRouteSpec, type RepoArtifact } from "../../../domain/index.js";
import { scanJsRoutes } from "./jsRouteScanner.js";
import { scanLaravelRoutes } from "./laravelRouteScanner.js";
import { OpenApiReader, type OpenApiDocument } from "./openApiReader.js";
import { joinPaths, type FoundRoute, type SourceLocation } from "./routePath.js";
import { scanZodObjects } from "./zodObjectScanner.js";

export interface ContractSources {
  rootDir: string;
  /** JSON and YAML files, by path relative to the root. */
  documents: string[];
  /** Source code by path relative to the root. */
  js: ReadonlyMap<string, string>;
  php: ReadonlyMap<string, string>;
  /** Use this OpenAPI document instead of looking for them. */
  openApiFile?: string;
  onWarning: (message: string) => void;
}

const MAX_LISTED = 5;

/** Tests, fixtures and examples declare routes and specs that the product does not serve. */
export function isTestPath(path: string): boolean {
  return (
    /(^|\/)(tests?|__tests__|__mocks__|__fixtures__|fixtures|e2e|examples?)\//i.test(path) ||
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(path)
  );
}

function readDocuments(sources: ContractSources): OpenApiDocument[] {
  const reader = new OpenApiReader(sources.rootDir, sources.onWarning);
  if (sources.openApiFile !== undefined) {
    const file = resolve(sources.openApiFile);
    if (!existsSync(file)) throw new Error(`OpenAPI file not found: ${file}`);
    const path = relative(sources.rootDir, file).replace(/\\/g, "/");
    const document = reader.read(path);
    if (!document) throw new Error(`Not an OpenAPI 3 or Swagger 2 document: ${file}`);
    return [document];
  }
  return sources.documents
    .filter((path) => !isTestPath(path))
    .flatMap((path) => {
      try {
        return reader.read(path) ?? [];
      } catch (err) {
        const reason = err instanceof Error ? err.message.split("\n")[0] : String(err);
        sources.onWarning(`${path} looks like an OpenAPI file but could not be parsed: ${reason}`);
        return [];
      }
    });
}

/**
 * The document's routes, with its server base path only if that makes more of them match the
 * code: a gateway may add the base path, in which case the code never mentions it.
 */
function routesOf(document: OpenApiDocument, code: readonly FoundRoute[]): OpenApiRouteSpec[] {
  if (document.basePath === "") return document.routes;
  const inCode = new Set(
    code.flatMap(({ methods, path }) => methods.map((method) => routeMatchKey({ method, path })))
  );
  const matches = (routes: OpenApiRouteSpec[]): number =>
    routes.filter((route) => inCode.has(routeMatchKey(route))).length;
  const prefixed = document.routes.map((route) => ({
    ...route,
    path: joinPaths(document.basePath, route.path)
  }));
  return matches(prefixed) > matches(document.routes) ? prefixed : document.routes;
}

function skippedWarning(skipped: readonly SourceLocation[]): string {
  const places = [...new Set(skipped.map(({ file, line }) => `${file}:${line}`))];
  const more = places.length > MAX_LISTED ? ` and ${places.length - MAX_LISTED} more` : "";
  return `${places.length} route(s) left out of the OpenAPI comparison because their full path could not be determined: ${places.slice(0, MAX_LISTED).join(", ")}${more}`;
}

/** Collects what the OPENAPI_SCHEMA_DRIFT rules compare. Without an OpenAPI file that is nothing. */
export function collectContractArtifacts(sources: ContractSources): RepoArtifact[] {
  const documents = readDocuments(sources);
  if (documents.length === 0) return [];

  const scans = [scanJsRoutes(sources.js), scanLaravelRoutes(sources.php)];
  const found = scans.flatMap((scan) => scan.routes);
  const skipped = scans.flatMap((scan) => scan.skipped);
  if (skipped.length > 0) sources.onWarning(skippedWarning(skipped));

  const artifacts: RepoArtifact[] = documents.map((document) => ({
    kind: "openapi_spec",
    path: document.path,
    routes: routesOf(document, found),
    schemas: document.schemas
  }));

  const documented = new Set(
    artifacts.flatMap((a) => (a.kind === "openapi_spec" ? a.routes.map(routeMatchKey) : []))
  );
  const byFile = new Map<string, Map<string, OpenApiRouteSpec>>();
  for (const { file, line, path, methods, fallbackMethod } of found) {
    const matching = methods.filter((method) => documented.has(routeMatchKey({ method, path })));
    const reported = matching.length > 0 ? matching : fallbackMethod ? [fallbackMethod] : [];
    const routes = byFile.get(file) ?? new Map<string, OpenApiRouteSpec>();
    byFile.set(file, routes);
    for (const method of reported) {
      const key = routeMatchKey({ method, path });
      if (!routes.has(key)) routes.set(key, { method, path, line });
    }
  }
  for (const [path, routes] of [...byFile].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (routes.size > 0) artifacts.push({ kind: "code_routes", path, routes: [...routes.values()] });
  }

  // Most Zod objects have nothing to do with the API, so only compare those named after a
  // component: `User` or `UserSchema` for `User`.
  const components = new Set(documents.flatMap((document) => Object.keys(document.schemas)));
  for (const [path, source] of sources.js) {
    for (const { name, fields } of scanZodObjects(source)) {
      const component = [name, name.replace(/Schema$/, "")].find((n) => components.has(n));
      if (component) artifacts.push({ kind: "zod_schema", path, name: component, fields });
    }
  }
  return artifacts;
}
