import { posix } from "node:path";
import { tokenizeJs, type JsToken } from "../jsImportScanner.js";
import {
  expandOptional,
  joinPaths,
  methodSpec,
  type FoundRoute,
  type RouteScan,
  type SourceLocation
} from "./routePath.js";

/**
 * Finds Express and Fastify routes, following routers and plugins across files.
 *
 * Expressions are evaluated just far enough to tell what holds a router, a function or a string.
 * Anything else evaluates to `undefined`. A route is reported only when the app it is mounted on
 * and its full path are both known.
 */

interface RouterNode {
  /** `root` is an app; `router` must be mounted; `param` is a function parameter. */
  kind: "root" | "router" | "param";
  /** False for a parameter that only turns out to be a router if a caller passes one. */
  certain: boolean;
  mounts: { parent: RouterNode; prefix: string | undefined }[];
  routes: { line: number; file: string; method: string; paths: string[] | undefined }[];
}

interface FunctionInfo {
  bodyStart: number;
  bodyEnd: number;
  isExpression: boolean;
  params: (RouterNode | undefined)[];
  returns: Lazy;
}

type Value =
  | { kind: "package"; name: string }
  | { kind: "router"; node: RouterNode }
  | { kind: "route"; node: RouterNode; paths: string[] | undefined }
  | { kind: "function"; module: Module; fn: FunctionInfo }
  | { kind: "module"; module: Module }
  | { kind: "object"; module: Module; open: number }
  | { kind: "strings"; values: string[]; isArray: boolean };

type Lazy = () => Value | undefined;

interface Declaration {
  start: number;
  end: number;
  value: Lazy;
}

interface Module {
  path: string;
  tokens: JsToken[];
  /** Index of the bracket that closes the one at each index. */
  closes: Map<number, number>;
  opens: Map<number, number>;
  functions: Map<number, FunctionInfo>;
  declarations: Map<string, Declaration[]>;
  exports: Map<string, Lazy>;
  reExports: string[];
  /** Routers created by a call, by the index of its `(`. */
  created: Map<number, RouterNode>;
}

const PACKAGES = new Set(["express", "fastify", "fastify-plugin"]);
const ROUTER_TYPES = new Set(["FastifyInstance", "Express", "Application", "Router", "IRouter"]);
const VERBS = new Set(["get", "post", "put", "patch", "delete", "options", "head", "all"]);
const EXTENSIONS = [".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"];
const CONTROL_WORDS = new Set(["if", "for", "while", "switch", "catch", "with", "return"]);
const MAX_DEPTH = 60;

/** Files that match none of this and are not imported by one that does cannot hold routes. */
const ROUTE_HINT_REGEX =
  /\b(express|fastify)\b|\.(get|post|put|patch|delete|options|head|all|use|register|route)\s*[(<]/;

function lazy(compute: Lazy): Lazy {
  let state: "new" | "running" | "done" = "new";
  let value: Value | undefined;
  return () => {
    if (state === "new") {
      state = "running";
      value = compute();
      state = "done";
    }
    return value;
  };
}

function newNode(kind: RouterNode["kind"], certain = true): RouterNode {
  return { kind, certain, mounts: [], routes: [] };
}

function textValue(text: string | undefined): Value | undefined {
  return text === undefined ? undefined : { kind: "strings", values: [text], isArray: false };
}

function textOf(value: Value | undefined): string | undefined {
  return value?.kind === "strings" && !value.isArray ? value.values[0] : undefined;
}

function join(left: string | undefined, right: string | undefined): string | undefined {
  return left === undefined || right === undefined ? undefined : left + right;
}

/** Express/Fastify path syntax to OpenAPI. Returns no paths for wildcards. */
function toOpenApiPaths(path: string): string[] {
  if (path.includes("*")) return [];
  // Drop the constraint in `:id(\\d+)`; constraints may nest parentheses.
  let plain = path;
  for (let previous = ""; previous !== plain; ) {
    previous = plain;
    plain = plain.replace(/\([^()]*\)/g, "");
  }
  return expandOptional(plain, /\{([^{}]*)\}/)
    .flatMap((p) => expandOptional(p, /(\/:\w+)\?/))
    .map((p) => p.replace(/:(\w+)/g, "{$1}"));
}

class JsRouteAnalyzer {
  private readonly modules = new Map<string, Module>();
  private readonly nodes: RouterNode[] = [];
  private depth = 0;

  constructor(private readonly sources: ReadonlyMap<string, string>) {}

  public scan(): RouteScan {
    for (const [path, source] of this.sources) if (ROUTE_HINT_REGEX.test(source)) this.load(path);
    // Loading a module adds the ones it takes routers from, and this loop visits those too.
    for (const m of this.modules.values()) this.scanCalls(m);

    const routes: FoundRoute[] = [];
    const skipped: SourceLocation[] = [];
    for (const node of this.nodes) {
      const prefixes = this.prefixesOf(node);
      for (const { file, line, method, paths } of node.routes) {
        for (const prefix of prefixes) {
          if (prefix === undefined || !paths) {
            skipped.push({ file, line });
            continue;
          }
          for (const path of paths.flatMap((p) => toOpenApiPaths(joinPaths(prefix, p)))) {
            routes.push({ file, line, path, ...methodSpec(method) });
          }
        }
      }
    }
    return { routes, skipped };
  }

  private prefixesOf(node: RouterNode, visiting = new Set<RouterNode>()): (string | undefined)[] {
    if (node.kind === "root" && node.mounts.length === 0) return [""];
    if (visiting.has(node)) return [];
    visiting.add(node);
    const prefixes = new Set<string | undefined>();
    for (const { parent, prefix } of node.mounts) {
      for (const outer of this.prefixesOf(parent, visiting)) {
        prefixes.add(
          outer === undefined || prefix === undefined ? undefined : joinPaths(outer, prefix)
        );
      }
    }
    visiting.delete(node);
    if (prefixes.size === 0 && node.certain) prefixes.add(undefined);
    return [...prefixes];
  }

  // --- Module structure -------------------------------------------------------------------

  private load(path: string): Module {
    const cached = this.modules.get(path);
    if (cached) return cached;
    const m: Module = {
      path,
      tokens: tokenizeJs(this.sources.get(path)!),
      closes: new Map(),
      opens: new Map(),
      functions: new Map(),
      declarations: new Map(),
      exports: new Map(),
      reExports: [],
      created: new Map()
    };
    this.modules.set(path, m);

    const open: number[] = [];
    m.tokens.forEach((token, i) => {
      if (token.type !== "punct") return;
      if (["(", "[", "{", "${"].includes(token.value)) open.push(i);
      if ([")", "]", "}"].includes(token.value)) {
        const start = open.pop();
        if (start !== undefined) {
          m.closes.set(start, i);
          m.opens.set(i, start);
        }
      }
    });
    this.findFunctions(m);
    this.findDeclarations(m);
    return m;
  }

  private is(m: Module, index: number, value: string): boolean {
    const token = m.tokens[index];
    return token !== undefined && token.type !== "string" && token.value === value;
  }

  private word(m: Module, index: number): string | undefined {
    const token = m.tokens[index];
    return token?.type === "word" ? token.value : undefined;
  }

  private closeOf(m: Module, open: number): number {
    return m.closes.get(open) ?? m.tokens.length;
  }

  /** Index after the type arguments that start at `index`, or `index` if there are none. */
  private skipGenerics(m: Module, index: number): number {
    if (!this.is(m, index, "<")) return index;
    let depth = 0;
    for (let i = index; i < m.tokens.length; i++) {
      if (this.is(m, i, "<")) depth++;
      else if (this.is(m, i, ">") && !this.is(m, i - 1, "=")) {
        if (--depth === 0) return i + 1;
      } else if (m.closes.has(i)) i = this.closeOf(m, i);
      else if (m.opens.has(i) || this.is(m, i, ";")) return index;
    }
    return index;
  }

  /** The `[start, end)` ranges between the commas inside the bracket at `open`. */
  private items(m: Module, open: number): [number, number][] {
    const close = this.closeOf(m, open);
    const items: [number, number][] = [];
    let start = open + 1;
    for (let i = start; i < close; i++) {
      if (m.closes.has(i)) i = this.closeOf(m, i);
      else if (this.is(m, i, "<") && this.word(m, i - 1)) i = Math.max(i, this.skipGenerics(m, i) - 1);
      else if (this.is(m, i, ",")) {
        items.push([start, i]);
        start = i + 1;
      }
    }
    if (start < close) items.push([start, close]);
    return items;
  }

  private declare(m: Module, name: string, start: number, end: number, value: Lazy): void {
    const list = m.declarations.get(name) ?? [];
    list.push({ start, end, value: lazy(value) });
    m.declarations.set(name, list);
  }

  private findFunctions(m: Module): void {
    m.tokens.forEach((_, i) => {
      if (this.is(m, i, "=") && this.is(m, i + 1, ">") && this.word(m, i - 1)) {
        // `app => ...`, unless the word is the return type of `(app): T => ...`.
        if (!this.is(m, i - 2, ":")) this.addFunction(m, i - 1, [[i - 1, i]], i + 2);
      }
      if (!this.is(m, i, "(") || !m.closes.has(i)) return;
      let next = this.closeOf(m, i) + 1;
      if (this.is(m, next, ":")) {
        // Return type.
        next++;
        while (this.word(m, next) || this.is(m, next, ".") || this.is(m, next, "|")) {
          next = this.skipGenerics(m, next + 1);
        }
      }
      if (this.is(m, next, "=") && this.is(m, next + 1, ">")) {
        this.addFunction(m, i, this.items(m, i), next + 2);
      } else if (this.is(m, next, "{")) {
        const before = this.word(m, i - 1);
        if (before && !CONTROL_WORDS.has(before)) this.addFunction(m, i, this.items(m, i), next);
      }
    });
  }

  private addFunction(
    m: Module,
    paramsStart: number,
    params: [number, number][],
    bodyStart: number
  ): void {
    const isExpression = !this.is(m, bodyStart, "{");
    let bodyEnd = bodyStart;
    if (!isExpression) bodyEnd = this.closeOf(m, bodyStart) + 1;
    else {
      while (bodyEnd < m.tokens.length && !m.opens.has(bodyEnd)) {
        if (this.is(m, bodyEnd, ",") || this.is(m, bodyEnd, ";")) break;
        bodyEnd = m.closes.has(bodyEnd) ? this.closeOf(m, bodyEnd) + 1 : bodyEnd + 1;
      }
    }
    const nodes = params.map(([start, end]) => {
      const name = this.word(m, start);
      if (!name) {
        // A destructured parameter still hides outer names.
        for (let i = start; i < end; i++) {
          const inner = this.word(m, i);
          if (inner) this.declare(m, inner, paramsStart, bodyEnd, () => undefined);
        }
        return undefined;
      }
      let type: string | undefined;
      if (this.is(m, start + 1, ":")) {
        let i = start + 2;
        while (this.is(m, i + 1, ".")) i += 2;
        type = this.word(m, i);
      }
      const node = newNode("param", type !== undefined && ROUTER_TYPES.has(type));
      this.nodes.push(node);
      this.declare(m, name, paramsStart, bodyEnd, () => ({ kind: "router", node }));
      return node;
    });
    const fn: FunctionInfo = {
      bodyStart,
      bodyEnd,
      isExpression,
      params: nodes,
      returns: lazy(() => this.returnValue(m, fn))
    };
    m.functions.set(paramsStart, fn);

    // `function name(`, also when it is a named function expression.
    const name = this.word(m, paramsStart - 1);
    if (name && (this.is(m, paramsStart - 2, "function") || this.is(m, paramsStart - 2, "*"))) {
      this.declare(m, name, 0, m.tokens.length, () => ({ kind: "function", module: m, fn }));
    }
  }

  private findDeclarations(m: Module): void {
    const blocks: number[] = [];
    const evaluateAt = (index: number): Lazy => lazy(() => this.evaluate(m, index).value);

    m.tokens.forEach((token, i) => {
      if (this.is(m, i, "{")) blocks.push(i);
      if (this.is(m, i, "}") && blocks[blocks.length - 1] === m.opens.get(i)) blocks.pop();
      if (token.type !== "word") return;

      if (token.value === "const" || token.value === "let" || token.value === "var") {
        const block = blocks[blocks.length - 1];
        const start = block ?? 0;
        const end = block === undefined ? m.tokens.length : this.closeOf(m, block);
        this.addVariable(m, i + 1, start, end);
      } else if (token.value === "import" && !this.is(m, i - 1, ".")) {
        this.addImport(m, i + 1);
      } else if (token.value === "export") {
        this.addExport(m, i + 1);
      } else if (token.value === "this" && this.is(m, i + 1, ".") && this.is(m, i + 3, "=")) {
        const name = this.word(m, i + 2);
        if (name && !this.is(m, i + 4, "=")) {
          this.declare(m, `this.${name}`, 0, m.tokens.length, evaluateAt(i + 4));
        }
      } else if (token.value === "exports" && !this.is(m, i + 2, "(")) {
        const isModule = this.is(m, i - 1, ".") && this.is(m, i - 2, "module");
        if (isModule && this.is(m, i + 1, "=")) {
          // `module.exports = exports = x`
          const from = this.is(m, i + 2, "exports") && this.is(m, i + 3, "=") ? i + 4 : i + 2;
          m.exports.set("default", evaluateAt(from));
        }
        const name = this.is(m, i + 1, ".") ? this.word(m, i + 2) : undefined;
        if (name && this.is(m, i + 3, "=")) m.exports.set(name, evaluateAt(i + 4));
      }
    });
  }

  private addVariable(m: Module, index: number, start: number, end: number): void {
    const name = this.word(m, index);
    if (name) {
      let i = index + 1;
      if (this.is(m, i, ":")) {
        while (i < end && !this.is(m, i, ";") && !(this.is(m, i, "=") && !this.is(m, i + 1, ">"))) {
          i = m.closes.has(i) ? this.closeOf(m, i) + 1 : i + 1;
        }
      }
      const value = this.is(m, i, "=") ? i + 1 : undefined;
      this.declare(m, name, start, end, () =>
        value === undefined ? undefined : this.evaluate(m, value).value
      );
      return;
    }
    if (!this.is(m, index, "{")) return;
    const close = this.closeOf(m, index);
    const source = lazy(() =>
      this.is(m, close + 1, "=") ? this.evaluate(m, close + 2).value : undefined
    );
    for (const [from, to] of this.items(m, index)) {
      const key = this.word(m, from);
      const local = this.is(m, from + 1, ":") && from + 2 < to ? this.word(m, from + 2) : key;
      if (key && local) this.declare(m, local, start, end, () => this.member(source(), key));
    }
  }

  /** `{ a, b as c }` as `[name in source, name given]` pairs. */
  private specifiers(m: Module, open: number): [string, string][] {
    return this.items(m, open).flatMap(([from, to]): [string, string][] => {
      const start = this.is(m, from, "type") && to - from > 1 && !this.is(m, from + 1, "as") ? from + 1 : from;
      const name = this.word(m, start);
      const given = this.is(m, start + 1, "as") ? this.word(m, start + 2) : name;
      return name && given ? [[name, given]] : [];
    });
  }

  private addImport(m: Module, index: number): void {
    const bindings: { local: string; name: string | undefined }[] = [];
    for (let i = index; i < m.tokens.length; i++) {
      const token = m.tokens[i]!;
      if (this.is(m, i, "from") && m.tokens[i + 1]?.type === "string") {
        const specifier = m.tokens[i + 1]!.value;
        for (const { local, name } of bindings) {
          this.declare(m, local, 0, m.tokens.length, () => {
            const source = this.moduleValue(m, specifier);
            return name === undefined ? source : this.member(source, name);
          });
        }
        return;
      }
      if (this.is(m, i, "{")) {
        for (const [name, local] of this.specifiers(m, i)) bindings.push({ local, name });
        i = this.closeOf(m, i);
      } else if (this.is(m, i, "*") && this.is(m, i + 1, "as")) {
        const local = this.word(m, i + 2);
        if (local) bindings.push({ local, name: undefined });
        i += 2;
      } else if (token.type === "word") {
        bindings.push({ local: token.value, name: "default" });
      } else if (!this.is(m, i, ",")) return;
    }
  }

  private addExport(m: Module, index: number): void {
    const local = (name: string, at: number): Lazy => lazy(() => this.lookup(m, name, at));
    if (this.is(m, index, "default")) {
      // `export default function name(` and `export default name` both evaluate from here.
      m.exports.set("default", lazy(() => this.evaluate(m, index + 1).value));
    } else if (this.is(m, index, "{")) {
      const after = this.closeOf(m, index) + 1;
      const from = this.is(m, after, "from") ? m.tokens[after + 1]?.value : undefined;
      for (const [name, given] of this.specifiers(m, index)) {
        m.exports.set(
          given,
          from === undefined
            ? local(name, index)
            : lazy(() => this.member(this.moduleValue(m, from), name))
        );
      }
    } else if (this.is(m, index, "*") && this.is(m, index + 1, "from")) {
      const specifier = m.tokens[index + 2]?.value;
      if (specifier) m.reExports.push(specifier);
    } else {
      let i = index;
      while (["async", "const", "let", "var", "function"].includes(this.word(m, i) ?? "")) i++;
      const name = i > index ? this.word(m, i) : undefined;
      if (name) m.exports.set(name, local(name, i));
    }
  }

  // --- Evaluation -------------------------------------------------------------------------

  private lookup(m: Module, name: string, index: number): Value | undefined {
    let best: Declaration | undefined;
    for (const d of m.declarations.get(name) ?? []) {
      if (index < d.start || index >= d.end) continue;
      if (!best || d.end - d.start < best.end - best.start) best = d;
    }
    return best?.value();
  }

  private moduleValue(m: Module, specifier: string): Value | undefined {
    if (PACKAGES.has(specifier)) return { kind: "package", name: specifier };
    if (!/^\.\.?(\/|$)/.test(specifier)) return undefined;
    const base = posix.join(posix.dirname(m.path), specifier);
    const stem = base.replace(/\.[cm]?jsx?$/, "");
    const candidates = [
      base,
      ...EXTENSIONS.map((ext) => stem + ext),
      ...EXTENSIONS.map((ext) => base + ext),
      ...EXTENSIONS.map((ext) => posix.join(base, `index${ext}`))
    ];
    const path = candidates.find((candidate) => this.sources.has(candidate));
    return path === undefined ? undefined : { kind: "module", module: this.load(path) };
  }

  private exportOf(m: Module, name: string, seen = new Set<Module>()): Value | undefined {
    if (seen.has(m)) return undefined;
    seen.add(m);
    const own = m.exports.get(name);
    if (own) return own();
    for (const specifier of m.reExports) {
      const target = this.moduleValue(m, specifier);
      const found = target?.kind === "module" ? this.exportOf(target.module, name, seen) : undefined;
      if (found) return found;
    }
    const whole = name === "default" ? undefined : m.exports.get("default")?.();
    return whole?.kind === "object" ? this.member(whole, name) : undefined;
  }

  /** What a module stands for when used as a value: its default export or `module.exports`. */
  private unwrap(value: Value | undefined): Value | undefined {
    return value?.kind === "module" ? this.exportOf(value.module, "default") : value;
  }

  private member(value: Value | undefined, name: string): Value | undefined {
    if (value?.kind === "package") {
      if (value.name === "express" && name === "Router") return { kind: "package", name: "Router" };
      return name === "default" || name === value.name ? value : undefined;
    }
    if (value?.kind === "module") return this.exportOf(value.module, name);
    if (value?.kind === "object") return this.property(value.module, value.open, name);
    return undefined;
  }

  /** Index of the value of `name` in the object literal at `open`. */
  private propertyIndex(m: Module, open: number, name: string): number | undefined {
    for (const [start, end] of this.items(m, open)) {
      if (m.tokens[start]?.value !== name) continue;
      if (this.is(m, start + 1, ":")) return start + 2;
      if (end === start + 1) return start;
    }
    return undefined;
  }

  private property(m: Module, open: number, name: string): Value | undefined {
    const index = this.propertyIndex(m, open, name);
    return index === undefined ? undefined : this.evaluate(m, index).value;
  }

  private evaluate(
    m: Module,
    index: number,
    limit = m.tokens.length
  ): { value: Value | undefined; end: number } {
    if (this.depth >= MAX_DEPTH) return { value: undefined, end: index };
    this.depth++;
    try {
      let { value, end } = this.evaluatePrimary(m, index);
      while (end < limit) {
        if (this.is(m, end, "!") && !this.is(m, end + 1, "=")) end++;
        else if (this.is(m, end, "?") && this.is(m, end + 1, ".")) end++;
        else if (this.is(m, end, ".") && this.word(m, end + 1)) {
          const name = this.word(m, end + 1)!;
          const open = this.skipGenerics(m, end + 2);
          if (this.is(m, open, "(") && open < limit) {
            value = this.callMethod(m, value, name, open);
            end = this.closeOf(m, open) + 1;
          } else {
            value = this.member(value, name);
            end += 2;
          }
        } else {
          const open = this.skipGenerics(m, end);
          if (!this.is(m, open, "(") || open >= limit) break;
          value = this.call(m, value, open);
          end = this.closeOf(m, open) + 1;
        }
      }
      if (this.is(m, end, "+") && end < limit) {
        const right = this.evaluate(m, end + 1, limit);
        end = right.end;
        value = textValue(join(textOf(value), textOf(right.value)));
      }
      return { value, end };
    } finally {
      this.depth--;
    }
  }

  private evaluatePrimary(m: Module, index: number): { value: Value | undefined; end: number } {
    const token = m.tokens[index];
    if (!token) return { value: undefined, end: index };
    if (this.is(m, index, "async") || this.is(m, index, "await")) {
      return this.evaluatePrimary(m, index + 1);
    }
    if (this.is(m, index, "function")) {
      let params = index + 1;
      while (this.is(m, params, "*") || this.word(m, params)) params++;
      return this.evaluatePrimary(m, params);
    }
    const fn = m.functions.get(index);
    if (fn) return { value: { kind: "function", module: m, fn }, end: fn.bodyEnd };

    if (token.type === "string") {
      return { value: token.regex ? undefined : textValue(token.value), end: index + 1 };
    }
    if (token.value === "${") return this.evaluateTemplate(m, index);
    if (token.value === "(") {
      return { value: this.evaluate(m, index + 1).value, end: this.closeOf(m, index) + 1 };
    }
    if (token.value === "{") {
      return { value: { kind: "object", module: m, open: index }, end: this.closeOf(m, index) + 1 };
    }
    if (token.value === "[") {
      const values = this.items(m, index).map(([start]) => this.evaluate(m, start).value);
      const strings = values.flatMap((v) => (v?.kind === "strings" ? v.values : []));
      const complete = values.every((v) => v?.kind === "strings");
      return {
        value: complete ? { kind: "strings", values: strings, isArray: true } : undefined,
        end: this.closeOf(m, index) + 1
      };
    }
    if (token.type !== "word") return { value: undefined, end: index + 1 };
    if ((token.value === "require" || token.value === "import") && this.is(m, index + 1, "(")) {
      const specifier = m.tokens[index + 2];
      return {
        value: specifier?.type === "string" ? this.moduleValue(m, specifier.value) : undefined,
        end: this.closeOf(m, index + 1) + 1
      };
    }
    if (token.value === "this" && this.is(m, index + 1, ".")) {
      return { value: this.lookup(m, `this.${this.word(m, index + 2)}`, index), end: index + 3 };
    }
    return { value: this.lookup(m, token.value, index), end: index + 1 };
  }

  private evaluateTemplate(m: Module, index: number): { value: Value | undefined; end: number } {
    let text: string | undefined = "";
    let i = index;
    while (this.is(m, i, "${")) {
      const part = this.evaluate(m, i + 1).value;
      text = join(join(text, m.tokens[i]!.templateText), textOf(part));
      i = this.closeOf(m, i) + 1;
    }
    return { value: textValue(join(text, m.tokens[i]?.templateText)), end: i + 1 };
  }

  private call(m: Module, callee: Value | undefined, open: number): Value | undefined {
    const target = this.unwrap(callee);
    if (target?.kind === "function") return target.fn.returns();
    if (target?.kind !== "package") return undefined;
    if (target.name === "fastify-plugin") return this.evaluate(m, open + 1).value;
    let node = m.created.get(open);
    if (!node) {
      node = newNode(target.name === "Router" ? "router" : "root");
      m.created.set(open, node);
      this.nodes.push(node);
    }
    return { kind: "router", node };
  }

  private callMethod(
    m: Module,
    receiver: Value | undefined,
    name: string,
    open: number
  ): Value | undefined {
    // Express and Fastify methods return the instance they are called on.
    if (receiver?.kind === "route") return receiver;
    if (receiver?.kind === "router") {
      if (name !== "route" || this.is(m, open + 1, "{")) return receiver;
      return { kind: "route", node: receiver.node, paths: this.pathsAt(m, open + 1) };
    }
    return this.call(m, this.member(receiver, name), open);
  }

  private returnValue(m: Module, fn: FunctionInfo): Value | undefined {
    if (fn.isExpression) return this.evaluate(m, fn.bodyStart).value;
    for (let i = fn.bodyStart; i < fn.bodyEnd; i++) {
      const nested = m.functions.get(i);
      if (nested) i = nested.bodyEnd - 1;
      else if (this.is(m, i, "return")) {
        const { value } = this.evaluate(m, i + 1);
        if (value) return value;
      }
    }
    return undefined;
  }

  // --- Routes and mounts ------------------------------------------------------------------

  /** The path argument at `index`: no paths for a regex, `undefined` when it is not known. */
  private pathsAt(m: Module, index: number): string[] | undefined {
    if (m.tokens[index]?.regex) return [];
    const { value } = this.evaluate(m, index);
    return value?.kind === "strings" ? value.values : undefined;
  }

  /** Start of the expression that ends just before `end`, such as `a.b(c)` before a `.`. */
  private chainStart(m: Module, end: number): number {
    let i = end - 1;
    for (;;) {
      while (this.is(m, i, "!") || this.is(m, i, "?")) i--;
      if (this.is(m, i, ")")) {
        i = m.opens.get(i) ?? 0;
        let before = i - 1;
        if (this.is(m, before, ">")) {
          while (before > 0 && this.skipGenerics(m, before) !== i) {
            before = m.opens.get(before - 1) ?? before - 1;
          }
          before--;
        }
        if (this.is(m, before, ")")) {
          i = before;
          continue;
        }
        const word = this.word(m, before);
        if (!word || word === "await" || CONTROL_WORDS.has(word)) return i;
        i = before;
      }
      if (!this.is(m, i - 1, ".")) return i;
      i -= 2;
    }
  }

  private scanCalls(m: Module): void {
    m.tokens.forEach((_, open) => {
      if (!this.is(m, open, "(") || m.functions.has(open)) return;
      this.scanPassedRouters(m, open);
    });
    m.tokens.forEach((_, dot) => {
      const name = this.is(m, dot, ".") ? this.word(m, dot + 1) : undefined;
      if (!name || !(VERBS.has(name) || ["use", "register", "route"].includes(name))) return;
      const open = this.skipGenerics(m, dot + 2);
      if (!this.is(m, open, "(")) return;
      const receiver = this.evaluate(m, this.chainStart(m, dot), dot).value;
      if (receiver?.kind !== "router" && receiver?.kind !== "route") return;

      const { node } = receiver;
      const args = this.items(m, open).map(([start]) => start);
      const add = (method: string, paths: string[] | undefined): void => {
        node.routes.push({ file: m.path, line: m.tokens[dot + 1]!.line, method, paths });
      };
      if (receiver.kind === "route") {
        if (VERBS.has(name)) add(name, receiver.paths);
      } else if (VERBS.has(name)) {
        // With one argument, Express `app.get("setting")` reads a setting.
        if (args.length > 1) add(name, this.pathsAt(m, args[0]!));
      } else if (name === "use") {
        this.mountRouters(m, node, args);
      } else if (name === "register") {
        this.mountPlugin(m, node, args);
      } else if (this.is(m, open + 1, "{")) {
        const at = (key: string): number | undefined => this.propertyIndex(m, open + 1, key);
        const url = at("url") ?? at("path");
        const method = at("method");
        const methods = method === undefined ? undefined : this.pathsAt(m, method);
        const paths = methods && url !== undefined ? this.pathsAt(m, url) : undefined;
        for (const each of methods ?? ["ALL"]) add(each, paths);
      }
    });
  }

  /** `registerRoutes(app)`: the function's parameter is the router it is given. */
  private scanPassedRouters(m: Module, open: number): void {
    this.items(m, open).forEach(([start, end], position) => {
      if (!this.word(m, start)) return;
      const argument = this.evaluate(m, start, end);
      if (argument.value?.kind !== "router" || argument.end !== end) return;
      const callee = this.unwrap(this.evaluate(m, this.chainStart(m, open), open).value);
      if (callee?.kind !== "function") return;
      callee.fn.params[position]?.mounts.push({ parent: argument.value.node, prefix: "" });
    });
  }

  /** Express `app.use([path], ...handlers)`. */
  private mountRouters(m: Module, parent: RouterNode, args: number[]): void {
    const values = args.map((start) => this.unwrap(this.evaluate(m, start).value));
    const first = values[0];
    let prefixes: (string | undefined)[] = [""];
    if (first?.kind === "strings") prefixes = first.values;
    else if (args.length > 1 && !this.isHandler(m, args[0]!, first)) prefixes = [undefined];
    for (const value of values) {
      if (value?.kind !== "router") continue;
      for (const prefix of prefixes) value.node.mounts.push({ parent, prefix });
    }
  }

  /** Whether the first argument of `use` is middleware, as opposed to a path we cannot read. */
  private isHandler(m: Module, start: number, value: Value | undefined): boolean {
    if (value?.kind === "router") return value.node.certain;
    if (value) return true;
    const { end } = this.evaluate(m, start);
    return this.is(m, end - 1, ")");
  }

  /** Fastify `app.register(plugin, { prefix })`. */
  private mountPlugin(m: Module, parent: RouterNode, args: number[]): void {
    if (args[0] === undefined) return;
    const plugin = this.unwrap(this.evaluate(m, args[0]).value);
    if (plugin?.kind !== "function") return;
    let prefix: string | undefined = "";
    if (args[1] !== undefined) {
      const options = this.evaluate(m, args[1]).value;
      if (options?.kind !== "object") prefix = undefined;
      else {
        const { module, open } = options;
        const index = this.propertyIndex(module, open, "prefix");
        const spreads = this.items(module, open).some(([start]) => this.is(module, start, "..."));
        if (index !== undefined) prefix = this.pathsAt(module, index)?.[0];
        else if (spreads) prefix = undefined;
      }
    }
    plugin.fn.params[0]?.mounts.push({ parent, prefix });
  }
}

/** @param sources JavaScript and TypeScript files by path relative to the repo root */
export function scanJsRoutes(sources: ReadonlyMap<string, string>): RouteScan {
  return new JsRouteAnalyzer(sources).scan();
}
