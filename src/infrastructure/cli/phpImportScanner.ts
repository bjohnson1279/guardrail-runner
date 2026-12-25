import type { RepoImport } from "../../domain/index.js";
import type { SourceComment } from "./sourceComment.js";

/**
 * Finds `use` imports (and trait uses) in PHP source without a parser dependency.
 *
 * Comments, strings, heredocs and text outside PHP tags are skipped first, so they can
 * neither hide a `use` statement nor pass for one.
 */

export interface PhpToken {
  /** A name (possibly qualified), one punctuation character, or "" for a string literal. */
  value: string;
  line: number;
  /** Contents of a quoted string; unset when it interpolates variables. */
  text?: string;
}

type PhpImport = Pick<RepoImport, "targetSpecifier" | "line" | "kind">;

const OPEN_TAG_REGEX = /<\?(?:php(?=\s|$)|=|(?=\s))/gi;
const NAME_REGEX = /[\w\\\x80-\uffff]+/y;
const HEREDOC_START_REGEX = /<<<[ \t]*(["']?)([a-z_\x80-\uffff][\w\x80-\uffff]*)\1\r?\n/iy;
const LINE_COMMENT_END_REGEX = /\r|\n|\?>/g;

function matchAt(regex: RegExp, source: string, index: number): RegExpExecArray | null {
  regex.lastIndex = index;
  return regex.exec(source);
}

/** Index just past the quote that closes the string at `start`; PHP strings may span lines. */
function findStringEnd(source: string, start: number): number {
  let i = start + 1;
  while (i < source.length && source[i] !== source[start]) {
    i += source[i] === "\\" ? 2 : 1;
  }
  return i + 1;
}

function findHeredocEnd(source: string, bodyStart: number, label: string): number {
  // The closing label may be indented, and must not be the start of a longer name.
  const closing = new RegExp(`^[ \\t]*${label}(?![\\w\\x80-\\uffff])`, "gm");
  const match = matchAt(closing, source, bodyStart);
  return match ? match.index + match[0].length : source.length;
}

/** @param comments receives every comment in the source */
export function tokenizePhp(source: string, comments: SourceComment[] = []): PhpToken[] {
  const tokens: PhpToken[] = [];
  let pos = 0;
  let line = 1;

  const advanceTo = (end: number): void => {
    for (; pos < end && pos < source.length; pos++) if (source[pos] === "\n") line++;
  };
  /** Skips inline HTML up to and including the next opening tag. */
  const skipToPhp = (): void => {
    const tag = matchAt(OPEN_TAG_REGEX, source, pos);
    advanceTo(tag ? tag.index + tag[0].length : source.length);
  };

  skipToPhp();
  while (pos < source.length) {
    const char = source[pos]!;
    const next = source[pos + 1];
    if (/\s/.test(char)) {
      advanceTo(pos + 1);
    } else if (char === "?" && next === ">") {
      // A closing tag also ends the statement.
      tokens.push({ value: ";", line });
      skipToPhp();
    } else if ((char === "/" && next === "/") || (char === "#" && next !== "[")) {
      const end = matchAt(LINE_COMMENT_END_REGEX, source, pos)?.index ?? source.length;
      comments.push({ text: source.slice(pos + (char === "#" ? 1 : 2), end), line, endLine: line });
      advanceTo(end);
    } else if (char === "/" && next === "*") {
      const close = source.indexOf("*/", pos + 2);
      const end = close === -1 ? source.length : close;
      const start = { text: source.slice(pos + 2, end), line };
      advanceTo(end + 2);
      comments.push({ ...start, endLine: line });
    } else if (char === "'" || char === '"' || char === "`") {
      const end = findStringEnd(source, pos);
      const text = source.slice(pos + 1, end - 1);
      const literal = char === "'" || (char === '"' && !text.includes("$"));
      tokens.push({ value: "", line, ...(literal ? { text } : {}) });
      advanceTo(end);
    } else {
      const heredoc = matchAt(HEREDOC_START_REGEX, source, pos);
      if (heredoc) {
        tokens.push({ value: "", line });
        advanceTo(findHeredocEnd(source, pos + heredoc[0].length, heredoc[2]!));
      } else {
        const value = matchAt(NAME_REGEX, source, pos)?.[0] ?? char;
        tokens.push({ value, line });
        pos += value.length;
      }
    }
  }
  return tokens;
}

export function scanPhpImports(source: string): PhpImport[] {
  const tokens = tokenizePhp(source);
  const imports: PhpImport[] = [];

  const valueAt = (index: number): string => tokens[index]?.value ?? "";
  const isName = (index: number): boolean => matchAt(NAME_REGEX, valueAt(index), 0) !== null;
  const isKeyword = (index: number, keyword: string): boolean =>
    valueAt(index).toLowerCase() === keyword;

  /** Reads `A, function b, C as D` from `index`; returns the index after the list. */
  const readNames = (index: number, prefix: string, line: number): number => {
    let i = index;
    for (;;) {
      if ((isKeyword(i, "function") || isKeyword(i, "const")) && isName(i + 1)) i++;
      if (!isName(i)) return i;
      const name = prefix + valueAt(i++);
      if (name.endsWith("\\") && valueAt(i) === "{") {
        i = readNames(i + 1, name, line) + 1;
      } else {
        imports.push({ targetSpecifier: name, line, kind: "php-use" });
        if (isKeyword(i, "as")) i += 2;
      }
      if (valueAt(i) !== ",") return i;
      i++;
    }
  };

  tokens.forEach((token, i) => {
    // `use` is an import only at the start of a statement: closures have `) use (`.
    const startsStatement = i === 0 || [";", "{", "}"].includes(valueAt(i - 1));
    if (startsStatement && isKeyword(i, "use")) readNames(i + 1, "", token.line);
  });

  return imports;
}
