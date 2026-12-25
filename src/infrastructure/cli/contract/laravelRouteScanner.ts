import { posix } from "node:path";
import { tokenizePhp, type PhpToken } from "../phpImportScanner.js";
import {
  expandOptional,
  joinPaths,
  methodSpec,
  type FoundRoute,
  type RouteScan,
  type SourceLocation
} from "./routePath.js";

/**
 * Finds Laravel API routes: `routes/api.php`, and the route files that it, `bootstrap/app.php`
 * or a service provider pulls in. Routes in the `web` middleware group are pages, not API
 * operations, so they are left out.
 */

interface PhpFile {
  path: string;
  tokens: PhpToken[];
  closes: Map<number, number>;
}

interface Call {
  name: string;
  open: number;
  line: number;
}

type Range = [start: number, end: number];

const VERBS = new Set(["get", "post", "put", "patch", "delete", "options", "any"]);
const RESOURCE_ACTIONS: Record<string, { method: string; suffix: string; onItem: boolean }> = {
  index: { method: "GET", suffix: "", onItem: false },
  create: { method: "GET", suffix: "create", onItem: false },
  store: { method: "POST", suffix: "", onItem: false },
  show: { method: "GET", suffix: "", onItem: true },
  edit: { method: "GET", suffix: "edit", onItem: true },
  update: { method: "PUT", suffix: "", onItem: true },
  destroy: { method: "DELETE", suffix: "", onItem: true }
};

function singular(word: string): string {
  return word.replace(/ies$/, "y").replace(/(?<!s)s$/, "").replace(/-/g, "_");
}

class LaravelAnalyzer {
  private readonly routes: FoundRoute[] = [];
  private readonly skipped: SourceLocation[] = [];
  private readonly visited = new Set<string>();
  private readonly active = new Set<string>();

  constructor(
    private readonly sources: ReadonlyMap<string, string>,
    /** Directory that holds `routes/`, relative to the repo root. */
    private readonly appRoot: string
  ) {}

  public scan(): RouteScan {
    const bootstrap = this.inApp("bootstrap/app.php");
    const providers = this.inApp("app/Providers/");
    for (const path of this.sources.keys()) {
      if (path === bootstrap || path.startsWith(providers)) this.scanFile(path, "");
    }
    const api = this.inApp("routes/api.php");
    if (!this.visited.has(api)) this.scanFile(api, "api");
    return { routes: this.routes, skipped: this.skipped };
  }

  private inApp(path: string): string {
    return posix.join(this.appRoot, path);
  }

  private scanFile(path: string, prefix: string | undefined): void {
    const source = this.sources.get(path);
    if (source === undefined || this.active.has(path)) return;
    this.visited.add(path);
    this.active.add(path);
    const file: PhpFile = { path, tokens: tokenizePhp(source), closes: new Map() };
    const open: number[] = [];
    file.tokens.forEach(({ value }, i) => {
      if (value === "(" || value === "[" || value === "{") open.push(i);
      if (value === ")" || value === "]" || value === "}") {
        const start = open.pop();
        if (start !== undefined) file.closes.set(start, i);
      }
    });
    this.scanRange(file, 0, file.tokens.length, prefix);
    this.active.delete(path);
  }

  private value(file: PhpFile, index: number): string {
    return file.tokens[index]?.value ?? "";
  }

  private closeOf(file: PhpFile, open: number): number {
    return file.closes.get(open) ?? file.tokens.length;
  }

  private items(file: PhpFile, open: number): Range[] {
    const close = this.closeOf(file, open);
    const items: Range[] = [];
    let start = open + 1;
    for (let i = start; i < close; i++) {
      if (file.closes.has(i)) i = this.closeOf(file, i);
      else if (this.value(file, i) === ",") {
        items.push([start, i]);
        start = i + 1;
      }
    }
    if (start < close) items.push([start, close]);
    return items;
  }

  /** The text of an argument that is nothing but a string literal. */
  private text(file: PhpFile, range: Range | undefined): string | undefined {
    return range && range[1] - range[0] === 1 ? file.tokens[range[0]]?.text : undefined;
  }

  /** The strings of `'a'`, `'a', 'b'` or `['a', 'b']`; `undefined` if any is not a literal. */
  private texts(file: PhpFile, ranges: Range[]): string[] | undefined {
    const first = ranges[0];
    const list =
      first && this.value(file, first[0]) === "[" ? this.items(file, first[0]) : ranges;
    const texts = list.map((range) => this.text(file, range));
    return texts.every((t) => t !== undefined) ? texts : undefined;
  }

  /** The value of `'key' => value` in the array at `open`. */
  private entry(file: PhpFile, open: number, key: string): Range | undefined {
    for (const [start, end] of this.items(file, open)) {
      if (file.tokens[start]?.text === key && this.value(file, start + 1) === "=") {
        return [start + 3, end];
      }
    }
    return undefined;
  }

  /** The path of `base_path('x')` or `__DIR__.'/x'`. */
  private filePath(file: PhpFile, index: number): string | undefined {
    if (this.value(file, index) === "(") return this.filePath(file, index + 1);
    const text = file.tokens[index + 2]?.text;
    if (text === undefined) return undefined;
    if (this.value(file, index) === "base_path") return this.inApp(text);
    if (this.value(file, index) === "__DIR__") return posix.join(posix.dirname(file.path), text);
    return undefined;
  }

  private scanRange(file: PhpFile, start: number, end: number, prefix: string | undefined): void {
    for (let i = start; i < end; i++) {
      const value = this.value(file, i);
      if (/^(require|include)(_once)?$/i.test(value)) {
        const path = this.filePath(file, i + 1);
        if (path !== undefined) this.scanFile(path, prefix);
      } else if (value === "withRouting" && this.value(file, i + 1) === "(") {
        this.scanWithRouting(file, i + 1);
      } else if (
        /(^|\\)Route$/.test(value) &&
        this.value(file, i + 1) === ":" &&
        this.value(file, i + 2) === ":"
      ) {
        const { calls, end: chainEnd } = this.chain(file, i + 3);
        this.scanChain(file, calls, prefix);
        i = Math.max(i, chainEnd - 1);
      }
    }
  }

  /** Reads `name(...)->name(...)` from `index`. */
  private chain(file: PhpFile, index: number): { calls: Call[]; end: number } {
    const calls: Call[] = [];
    let i = index;
    while (this.value(file, i + 1) === "(") {
      calls.push({ name: this.value(file, i), open: i + 1, line: file.tokens[i]!.line });
      i = this.closeOf(file, i + 1) + 1;
      if (this.value(file, i) !== "-" || this.value(file, i + 1) !== ">") break;
      i += 2;
    }
    return { calls, end: i };
  }

  /** Laravel 11+: `->withRouting(api: __DIR__.'/../routes/api.php', apiPrefix: 'x')`. */
  private scanWithRouting(file: PhpFile, open: number): void {
    const named = (name: string): Range | undefined => {
      const item = this.items(file, open).find(
        ([start]) => this.value(file, start) === name && this.value(file, start + 1) === ":"
      );
      return item && [item[0] + 2, item[1]];
    };
    const api = named("api");
    if (!api) return;
    const prefixRange = named("apiPrefix");
    const prefix = prefixRange ? this.text(file, prefixRange) : "api";
    const starts =
      this.value(file, api[0]) === "[" ? this.items(file, api[0]).map(([s]) => s) : [api[0]];
    for (const start of starts) {
      const path = this.filePath(file, start);
      if (path !== undefined) this.scanFile(path, prefix);
    }
  }

  private scanChain(file: PhpFile, calls: Call[], outer: string | undefined): void {
    let prefix = outer;
    const addPrefix = (part: string | undefined): void => {
      prefix = prefix === undefined || part === undefined ? undefined : joinPaths(prefix, part);
    };
    const args = (call: Call): Range[] => this.items(file, call.open);
    for (const call of calls) {
      if (call.name === "prefix") addPrefix(this.text(file, args(call)[0]));
      if (call.name === "middleware" && this.texts(file, args(call))?.includes("web")) return;
    }

    for (const call of calls) {
      const [first, second] = args(call);
      if (!first) continue;
      const add = (methods: string[], path: string | undefined): void => {
        if (prefix === undefined || path === undefined) {
          this.skipped.push({ file: file.path, line: call.line });
          return;
        }
        // `{user:slug}` binds by column; the parameter is still `user`.
        const plain = joinPaths(prefix, path).replace(/\{(\w+):\w+(\??)\}/g, "{$1$2}");
        for (const each of expandOptional(plain, /(\/\{\w+)\?(\})/)) {
          for (const method of methods) {
            this.routes.push({ file: file.path, line: call.line, path: each, ...methodSpec(method) });
          }
        }
      };

      if (VERBS.has(call.name)) {
        add([call.name], this.text(file, first));
      } else if (call.name === "match") {
        const methods = this.texts(file, [first]);
        add(methods ?? ["any"], methods && second ? this.text(file, second) : undefined);
      } else if (call.name === "resource" || call.name === "apiResource") {
        this.addResource(file, call, this.text(file, first), calls, prefix);
      } else if (call.name === "resources" || call.name === "apiResources") {
        if (this.value(file, first[0]) !== "[") add(["any"], undefined);
        else {
          for (const [start] of this.items(file, first[0])) {
            this.addResource(file, call, file.tokens[start]?.text, calls, prefix);
          }
        }
      } else if (call.name === "group") {
        this.scanGroup(file, first, second, prefix);
      }
    }
  }

  private scanGroup(
    file: PhpFile,
    first: Range,
    second: Range | undefined,
    outer: string | undefined
  ): void {
    let prefix = outer;
    if (second && this.value(file, first[0]) === "[") {
      const own = this.entry(file, first[0], "prefix");
      if (own) {
        const text = this.text(file, own);
        prefix = prefix === undefined || text === undefined ? undefined : joinPaths(prefix, text);
      }
      const middleware = this.entry(file, first[0], "middleware");
      if (middleware && this.texts(file, [middleware])?.includes("web")) return;
    }
    const [start, end] = second ?? first;
    const path = this.filePath(file, start);
    if (path !== undefined) {
      this.scanFile(path, prefix);
      return;
    }
    for (let i = start; i < end; i++) {
      if (this.value(file, i) === "{") {
        this.scanRange(file, i + 1, this.closeOf(file, i), prefix);
        return;
      }
    }
  }

  private addResource(
    file: PhpFile,
    call: Call,
    name: string | undefined,
    calls: Call[],
    prefix: string | undefined
  ): void {
    let actions = Object.keys(RESOURCE_ACTIONS);
    if (call.name.startsWith("api")) actions = actions.filter((a) => a !== "create" && a !== "edit");
    let known = name !== undefined && prefix !== undefined;
    for (const filter of calls) {
      if (filter.name === "shallow") known = false;
      if (filter.name !== "only" && filter.name !== "except") continue;
      const listed = this.texts(file, this.items(file, filter.open));
      if (!listed) known = false;
      else actions = actions.filter((a) => listed.includes(a) === (filter.name === "only"));
    }
    if (!known || name === undefined || prefix === undefined) {
      this.skipped.push({ file: file.path, line: call.line });
      return;
    }

    // `photos.comments` nests: photos/{photo}/comments/{comment}.
    const parts = name.split(".");
    const parameter = (part: string): string => `{${singular(part.split("/").pop()!)}}`;
    const parents = parts.slice(0, -1).flatMap((part) => [part, parameter(part)]);
    const last = parts[parts.length - 1]!;
    const collection = joinPaths(prefix, ...parents, last);
    for (const action of actions) {
      const { method, suffix, onItem } = RESOURCE_ACTIONS[action]!;
      this.routes.push({
        file: file.path,
        line: call.line,
        path: joinPaths(collection, onItem ? parameter(last) : "", suffix),
        // Laravel answers both PUT and PATCH for updates; documenting either is enough.
        methods: action === "update" ? ["PUT", "PATCH"] : [method],
        fallbackMethod: method
      });
    }
  }
}

/** @param sources PHP files by path relative to the repo root */
export function scanLaravelRoutes(sources: ReadonlyMap<string, string>): RouteScan {
  const result: RouteScan = { routes: [], skipped: [] };
  for (const path of sources.keys()) {
    const root = /^(.*\/)?routes\/api\.php$/.exec(path);
    if (!root) continue;
    const { routes, skipped } = new LaravelAnalyzer(sources, root[1] ?? "").scan();
    result.routes.push(...routes);
    result.skipped.push(...skipped);
  }
  return result;
}
