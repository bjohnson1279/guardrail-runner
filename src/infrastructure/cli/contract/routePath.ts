/** A route found in source code, before it is compared with the OpenAPI documents. */
export interface FoundRoute {
  file: string;
  line: number;
  path: string;
  /** Methods the route answers. Only the documented ones are reported when any is documented. */
  methods: readonly string[];
  /** Method to report when none of `methods` is documented; unset to report nothing. */
  fallbackMethod?: string;
}

export interface SourceLocation {
  file: string;
  line: number;
}

export interface RouteScan {
  routes: FoundRoute[];
  /** Routes that exist but whose full path could not be worked out. */
  skipped: SourceLocation[];
}

export const ALL_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"] as const;

/** Methods to match and report for a route declared with `method`. */
export function methodSpec(method: string): Pick<FoundRoute, "methods" | "fallbackMethod"> {
  const name = method.toUpperCase();
  if (name === "ALL" || name === "ANY") return { methods: ALL_METHODS, fallbackMethod: "ANY" };
  // Explicit OPTIONS and HEAD handlers are CORS or cache plumbing that specs normally leave out.
  if (name === "OPTIONS" || name === "HEAD") return { methods: [name] };
  return { methods: [name], fallbackMethod: name };
}

export function joinPaths(...parts: string[]): string {
  const joined = parts
    .map((part) => part.replace(/^\/+|\/+$/g, ""))
    .filter(Boolean)
    .join("/");
  return `/${joined}`;
}

/**
 * Expands each optional segment into a path without it and a path with it.
 * @param optional matches one segment; its groups are the text to keep when the segment is there
 */
export function expandOptional(path: string, optional: RegExp): string[] {
  const match = optional.exec(path);
  if (!match) return [path];
  const before = path.slice(0, match.index);
  const after = path.slice(match.index + match[0].length);
  return [before + after, before + match.slice(1).join("") + after].flatMap((p) =>
    expandOptional(p, optional)
  );
}
