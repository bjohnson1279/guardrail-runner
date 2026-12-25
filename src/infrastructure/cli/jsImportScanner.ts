import type { RepoImport } from "../../domain/index.js";
import type { SourceComment } from "./sourceComment.js";

/**
 * Finds module references in JavaScript/TypeScript source without a parser dependency.
 *
 * The source is split into tokens first, so comments, strings, templates and regex literals
 * can neither hide an import nor pass for one. Syntax that is ambiguous without a full parser
 * (JSX text, a regex literal after `)` or `}`) degrades to punctuation instead of an error.
 */

export interface JsToken {
  type: "word" | "string" | "punct";
  /** The text; for strings, the raw characters between the quotes. */
  value: string;
  line: number;
  /** The token is a regex literal, which is typed as a string. */
  regex?: boolean;
  /** On the `${` and closing backtick of a template: the template text just before it. */
  templateText?: string;
}

type JsImport = Pick<RepoImport, "targetSpecifier" | "line" | "kind">;

const WORD_REGEX = /[\p{ID_Continue}$]+/uy;
const REGEX_LITERAL_REGEX = /\/(?:[^/\\[\r\n]|\\.|\[(?:[^\]\\\r\n]|\\.)*\])+\/[a-z]*/y;

/** Words after which `/` starts a regex literal rather than a division. */
const WORDS_BEFORE_REGEX = new Set([
  "await",
  "case",
  "delete",
  "do",
  "else",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield"
]);

/** Index just past the closing quote, or -1 when the string is not closed on its line. */
function findStringEnd(source: string, start: number): number {
  const quote = source[start];
  for (let i = start + 1; i < source.length; i++) {
    const char = source[i];
    if (char === quote) return i + 1;
    if (char === "\n") return -1;
    if (char === "\\") {
      // An escaped line break continues the string; CRLF is one break.
      i += source.startsWith("\r\n", i + 1) ? 2 : 1;
    }
  }
  return -1;
}

function startsRegexLiteral(previous: JsToken | undefined): boolean {
  if (!previous) return true;
  if (previous.type === "string") return false;
  if (previous.type === "word") return WORDS_BEFORE_REGEX.has(previous.value);
  // `<` is excluded because `</` closes a JSX element.
  return ![")", "]", "}", "<"].includes(previous.value);
}

/** @param comments receives every comment in the source */
export function tokenizeJs(source: string, comments: SourceComment[] = []): JsToken[] {
  const tokens: JsToken[] = [];
  // Open template literals. `braceDepth` counts braces inside the current `${...}`.
  const templates: {
    start: number;
    line: number;
    tokenCount: number;
    commentCount: number;
    braceDepth: number;
  }[] = [];
  let pos = source.startsWith("#!") ? Math.max(source.indexOf("\n"), 0) : 0;
  let line = 1;

  const push = (type: JsToken["type"], value: string, extra: Partial<JsToken> = {}): void => {
    tokens.push({ type, value, line, ...extra });
  };
  const advanceTo = (end: number): void => {
    for (; pos < end; pos++) if (source[pos] === "\n") line++;
  };
  /** Reads template text from `pos` up to the next `${`, the closing backtick, or the end. */
  const readTemplateText = (): void => {
    const template = templates[templates.length - 1]!;
    let i = pos;
    while (i < source.length && source[i] !== "`" && !source.startsWith("${", i)) {
      i += source[i] === "\\" ? 2 : 1;
    }
    if (i >= source.length) {
      advanceTo(source.length);
    } else if (source[i] === "`") {
      templates.pop();
      if (pos === template.start + 1) {
        // No substitutions, so this is a plain string.
        tokens.push({ type: "string", value: source.slice(pos, i), line });
      } else {
        push("punct", "`", { templateText: source.slice(pos, i) });
      }
      advanceTo(i + 1);
    } else {
      push("punct", "${", { templateText: source.slice(pos, i) });
      template.braceDepth = 0;
      advanceTo(i + 2);
    }
  };

  for (;;) {
    if (pos >= source.length) {
      const unclosed = templates[0];
      if (!unclosed) return tokens;
      // The backtick did not open a template (JSX text, say): rescan what follows it as code.
      templates.length = 0;
      tokens.length = unclosed.tokenCount;
      comments.length = unclosed.commentCount;
      pos = unclosed.start + 1;
      line = unclosed.line;
      push("punct", "?");
      continue;
    }

    const char = source[pos]!;
    if (/\s/.test(char)) {
      advanceTo(pos + 1);
      continue;
    }
    if (source.startsWith("//", pos)) {
      const newline = source.indexOf("\n", pos);
      const end = newline === -1 ? source.length : newline;
      comments.push({ text: source.slice(pos + 2, end), line, endLine: line });
      pos = end;
      continue;
    }
    if (source.startsWith("/*", pos)) {
      const end = source.indexOf("*/", pos + 2);
      if (end !== -1) {
        const start = { text: source.slice(pos + 2, end), line };
        advanceTo(end + 2);
        comments.push({ ...start, endLine: line });
        continue;
      }
    }
    if (char === '"' || char === "'") {
      const end = findStringEnd(source, pos);
      if (end !== -1) {
        push("string", source.slice(pos + 1, end - 1));
        advanceTo(end);
        continue;
      }
    }
    if (char === "`") {
      templates.push({
        start: pos,
        line,
        tokenCount: tokens.length,
        commentCount: comments.length,
        braceDepth: 0
      });
      pos++;
      readTemplateText();
      continue;
    }
    const template = templates[templates.length - 1];
    if (template && char === "{") template.braceDepth++;
    if (template && char === "}" && template.braceDepth-- === 0) {
      push("punct", "}");
      pos++;
      readTemplateText();
      continue;
    }
    if (char === "/" && startsRegexLiteral(tokens[tokens.length - 1])) {
      REGEX_LITERAL_REGEX.lastIndex = pos;
      const literal = REGEX_LITERAL_REGEX.exec(source);
      if (literal) {
        // Stands in for a value, so a following `/` is a division.
        push("string", literal[0], { regex: true });
        pos += literal[0].length;
        continue;
      }
    }
    WORD_REGEX.lastIndex = pos;
    const word = WORD_REGEX.exec(source)?.[0];
    const punct = source.startsWith("...", pos) ? "..." : char;
    push(word ? "word" : "punct", word ?? punct);
    pos += (word ?? punct).length;
  }
}

export function scanJsImports(source: string): JsImport[] {
  const tokens = tokenizeJs(source);
  const imports: JsImport[] = [];

  const is = (index: number, value: string): boolean =>
    tokens[index]?.type !== "string" && tokens[index]?.value === value;
  const stringAt = (index: number): string | undefined =>
    tokens[index]?.type === "string" ? tokens[index].value : undefined;

  /** The specifier of a call whose `(` is at `open`, if its first argument is just a string. */
  const callSpecifier = (open: number): string | undefined =>
    is(open, "(") && (is(open + 2, ")") || is(open + 2, ",")) ? stringAt(open + 1) : undefined;

  /** The specifier of an `import`/`export` clause that starts at `index` and ends in `from "x"`. */
  const clauseSpecifier = (index: number): string | undefined => {
    for (let i = index; i < tokens.length; i++) {
      if (is(i, "from") && stringAt(i + 1) !== undefined) return stringAt(i + 1);
      if (is(i, "{")) {
        while (i < tokens.length && !is(i, "}")) i++;
        // Nothing but `from` may follow the braces.
        return is(i + 1, "from") ? stringAt(i + 2) : undefined;
      }
      if (tokens[i]!.type === "punct" && !is(i, "*") && !is(i, ",")) return undefined;
    }
    return undefined;
  };

  tokens.forEach((token, i) => {
    if (token.type !== "word") return;
    const add = (targetSpecifier: string | undefined, kind: JsImport["kind"]): void => {
      if (targetSpecifier) imports.push({ targetSpecifier, line: token.line, kind });
    };

    if (token.value === "require") {
      const optionalCall = is(i + 1, "?") && is(i + 2, ".");
      add(callSpecifier(optionalCall ? i + 3 : i + 1), "cjs");
      return;
    }
    if (token.value !== "import" && token.value !== "export") return;
    // `api.import(...)` and `this.#import(...)` are ordinary methods.
    if (is(i - 1, ".") || is(i - 1, "#")) return;

    if (token.value === "import" && is(i + 1, "(")) {
      add(callSpecifier(i + 1), is(i - 1, "typeof") ? "type-only" : "dynamic");
      return;
    }
    // `import type from "x"` and `import type, { y } from "x"` import a value named `type`.
    const typeOnly =
      is(i + 1, "type") && !is(i + 2, ",") && !(is(i + 2, "from") && stringAt(i + 3) !== undefined);
    if (token.value === "import") {
      add(stringAt(i + 1) ?? clauseSpecifier(i + 1), typeOnly ? "type-only" : "esm");
      return;
    }
    // Only `export {` and `export *` can re-export; anything else is a declaration.
    const clause = typeOnly ? i + 2 : i + 1;
    if (is(clause, "{") || is(clause, "*")) {
      add(clauseSpecifier(clause), typeOnly ? "type-only" : "esm");
    }
  });

  return imports;
}
