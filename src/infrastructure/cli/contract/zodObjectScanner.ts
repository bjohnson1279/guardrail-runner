import { tokenizeJs, type JsToken } from "../jsImportScanner.js";

export interface ZodObject {
  name: string;
  fields: string[];
}

const OBJECT_METHODS = new Set(["object", "strictObject", "looseObject"]);

/** Methods that leave the set of fields as it is. */
const FIELD_PRESERVING = new Set([
  "brand",
  "catchall",
  "describe",
  "loose",
  "meta",
  "nullable",
  "openapi",
  "optional",
  "partial",
  "passthrough",
  "readonly",
  "refine",
  "required",
  "strict",
  "strip",
  "superRefine"
]);

/** Finds `const Name = z.object({ ... })` declarations whose fields are all written out. */
export function scanZodObjects(source: string): ZodObject[] {
  if (!/["']zod(\/[\w-]+)?["']/.test(source)) return [];
  const tokens = tokenizeJs(source);
  const is = (i: number, value: string): boolean =>
    tokens[i]?.type !== "string" && tokens[i]?.value === value;
  const isKey = (token: JsToken | undefined): token is JsToken =>
    token !== undefined && token.type !== "punct" && !token.regex;
  const skipBrackets = (open: number): number => {
    let depth = 0;
    for (let i = open; i < tokens.length; i++) {
      if (tokens[i]!.type !== "punct") continue;
      if (["(", "[", "{", "${"].includes(tokens[i]!.value)) depth++;
      if ([")", "]", "}"].includes(tokens[i]!.value) && --depth === 0) return i + 1;
    }
    return tokens.length;
  };

  const readFields = (open: number): string[] | undefined => {
    const fields: string[] = [];
    let i = open + 1;
    while (i < tokens.length && !is(i, "}")) {
      const key = tokens[i];
      if (!isKey(key) || !(is(i + 1, ":") || is(i + 1, ",") || is(i + 1, "}"))) return undefined;
      fields.push(key.value);
      i++;
      while (i < tokens.length && !is(i, ",") && !is(i, "}")) {
        const opens = ["(", "[", "{", "${"].some((bracket) => is(i, bracket));
        i = opens ? skipBrackets(i) : i + 1;
      }
      if (is(i, ",")) i++;
    }
    return fields;
  };

  const found: ZodObject[] = [];
  tokens.forEach((token, i) => {
    const name = tokens[i + 1];
    if (token.type !== "word" || token.value !== "const" || name?.type !== "word") return;
    if (!is(i + 2, "=") || !is(i + 3, "z") || !is(i + 4, ".")) return;
    if (!OBJECT_METHODS.has(tokens[i + 5]?.value ?? "") || !is(i + 6, "(") || !is(i + 7, "{")) return;
    let end = skipBrackets(i + 6);
    while (is(end, ".")) {
      if (!FIELD_PRESERVING.has(tokens[end + 1]?.value ?? "") || !is(end + 2, "(")) return;
      end = skipBrackets(end + 2);
    }
    const fields = readFields(i + 7);
    if (fields) found.push({ name: name.value, fields });
  });
  return found;
}
