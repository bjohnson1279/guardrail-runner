import { readFileSync } from "node:fs";
import { posix, relative, resolve } from "node:path";
import { parse } from "yaml";

type Json = Record<string, unknown>;

export interface OpenApiDocument {
  /** Path relative to the repo root. */
  path: string;
  /** Path that the document's server URL adds in front of every route, or "". */
  basePath: string;
  routes: { method: string; path: string }[];
  /** Property names by component, for components whose properties are all visible. */
  schemas: Record<string, string[]>;
}

const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

/** Cheap test for a top-level `openapi` or `swagger` version key, before parsing. */
const SPEC_KEY_REGEX = /(^|[{,\s])["']?(openapi|swagger)["']?\s*:\s*["']?[23]/;

function isObject(value: unknown): value is Json {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseDocument(path: string, content: string): unknown {
  return path.endsWith(".json") ? JSON.parse(content) : parse(content, { logLevel: "error" });
}

function basePathOf(document: Json): string {
  if (typeof document.basePath === "string") return document.basePath.replace(/\/+$/, "");
  const server: unknown = Array.isArray(document.servers) ? document.servers[0] : undefined;
  if (!isObject(server) || typeof server.url !== "string") return "";
  const variables = isObject(server.variables) ? server.variables : {};
  const url = server.url.replace(/\{([^{}]+)\}/g, (_, name: string) => {
    const variable = variables[name];
    return isObject(variable) ? String(variable.default ?? "") : "";
  });
  return url.replace(/^([a-z][a-z\d+.-]*:)?\/\/[^/]*/i, "").replace(/[?#].*$/, "").replace(/\/+$/, "");
}

export class OpenApiReader {
  private readonly documents = new Map<string, unknown>();

  constructor(
    private readonly rootDir: string,
    private readonly warn: (message: string) => void
  ) {}

  /**
   * Reads `path` as an OpenAPI or Swagger document.
   * @returns `undefined` when the file is some other kind of document
   */
  public read(path: string): OpenApiDocument | undefined {
    const content = readFileSync(resolve(this.rootDir, path), "utf8");
    if (!SPEC_KEY_REGEX.test(content)) return undefined;
    const document = parseDocument(path, content);
    if (!isObject(document) || !(document.openapi ?? document.swagger)) return undefined;
    if (!isObject(document.paths) && !isObject(document.components)) return undefined;
    this.documents.set(path, document);

    const routes: OpenApiDocument["routes"] = [];
    for (const [route, item] of Object.entries(isObject(document.paths) ? document.paths : {})) {
      if (!route.startsWith("/")) continue;
      const operations = this.dereference(path, item)?.value;
      if (!operations) {
        this.warn(`${path}: could not read the operations of ${route}, so it is ignored.`);
        continue;
      }
      for (const method of METHODS) {
        if (method in operations) routes.push({ method: method.toUpperCase(), path: route });
      }
    }

    const components = isObject(document.components) ? document.components.schemas : document.definitions;
    const schemas: OpenApiDocument["schemas"] = {};
    for (const [name, schema] of Object.entries(isObject(components) ? components : {})) {
      const fields = this.fieldsOf(path, schema);
      if (fields && fields.length > 0) schemas[name] = [...new Set(fields)];
    }
    return { path, basePath: basePathOf(document), routes, schemas };
  }

  /** Follows `$ref`s, which may point into other files under the repo root. */
  private dereference(
    path: string,
    value: unknown,
    depth = 0
  ): { path: string; value: Json } | undefined {
    if (!isObject(value) || depth > 20) return undefined;
    if (typeof value.$ref !== "string") return { path, value };
    const [file = "", pointer = ""] = value.$ref.split("#");
    if (/^[a-z][a-z\d+.-]*:/i.test(file)) return undefined;
    const target = file === "" ? path : posix.join(posix.dirname(path), file);
    let found = this.load(target);
    for (const key of pointer.split("/").slice(1)) {
      let name = key;
      try {
        name = decodeURIComponent(key);
      } catch {
        // Not percent-encoded.
      }
      name = name.replace(/~1/g, "/").replace(/~0/g, "~");
      found = isObject(found) && Object.hasOwn(found, name) ? found[name] : undefined;
    }
    return this.dereference(target, found, depth + 1);
  }

  private load(path: string): unknown {
    if (!this.documents.has(path)) {
      let document: unknown;
      const inRepo = !relative(this.rootDir, resolve(this.rootDir, path)).startsWith("..");
      try {
        if (inRepo) {
          document = parseDocument(path, readFileSync(resolve(this.rootDir, path), "utf8"));
        }
      } catch {
        // Reported by the caller, which knows what the reference was for.
      }
      this.documents.set(path, document);
    }
    return this.documents.get(path);
  }

  /** Property names of an object schema; `undefined` when they cannot all be known. */
  private fieldsOf(path: string, schema: unknown, depth = 0): string[] | undefined {
    const target = depth > 20 ? undefined : this.dereference(path, schema);
    if (!target) return undefined;
    const { properties, allOf, oneOf, anyOf } = target.value;
    if (oneOf ?? anyOf) return undefined;
    const fields = isObject(properties) ? Object.keys(properties) : [];
    for (const part of Array.isArray(allOf) ? allOf : []) {
      const inherited = this.fieldsOf(target.path, part, depth + 1);
      if (!inherited) return undefined;
      fields.push(...inherited);
    }
    return fields;
  }
}
