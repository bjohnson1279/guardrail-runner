import { DEFAULT_RULES, type InlineSuppression, type RepoFile } from "../../domain/index.js";
import { tokenizeJs } from "./jsImportScanner.js";
import { tokenizePhp } from "./phpImportScanner.js";
import type { SourceComment } from "./sourceComment.js";

/** A comment is a directive only when it starts with one, so prose can mention the syntax. */
const DIRECTIVE_REGEX = /^guardrail-ignore([\w-]*)\s*(.*)$/;

const KNOWN_RULE_IDS = new Set(DEFAULT_RULES.map((rule) => rule.id));

/** The comment on one line, without the `*` that starts each line of a block comment. */
function flatten(text: string): string {
  return text.replace(/^\*+/, "").replace(/\s*\n\s*\**\s*/g, " ").trim();
}

/**
 * Reads `guardrail-ignore-(line|next-line|file) RULE-ID[, RULE-ID] -- reason` comments.
 *
 * A directive without a rule ID or a reason is reported and not applied.
 */
export function scanInlineIgnores(
  path: string,
  language: RepoFile["language"],
  content: string,
  onWarning: (message: string) => void
): InlineSuppression[] {
  // Most files have no directive, so do not tokenize them.
  if (!content.includes("guardrail-ignore")) return [];
  const comments: SourceComment[] = [];
  if (language === "php") tokenizePhp(content, comments);
  else tokenizeJs(content, comments);

  const suppressions: InlineSuppression[] = [];
  for (const comment of comments) {
    const directive = DIRECTIVE_REGEX.exec(flatten(comment.text));
    if (!directive) continue;
    const [, scope, body = ""] = directive;
    const warn = (problem: string): void =>
      onWarning(`${path}:${comment.line}: inline ignore ${problem}.`);

    if (scope !== "-line" && scope !== "-next-line" && scope !== "-file") {
      warn(
        "is not applied: use guardrail-ignore-line, guardrail-ignore-next-line or guardrail-ignore-file"
      );
      continue;
    }
    const [, idList = "", reason = ""] = /^(.*?)(?:(?:^|\s)--(?:\s+(.*))?)?$/.exec(body) ?? [];
    const ids = idList.split(/[\s,]+/).filter(Boolean);
    if (ids.length === 0) {
      warn("is not applied: it names no rule ID");
      continue;
    }
    if (!reason) {
      warn('is not applied: it needs a reason, as in "DDD-001 -- why this is accepted"');
      continue;
    }
    const unknown = ids.filter((id) => !KNOWN_RULE_IDS.has(id));
    if (unknown.length > 0) warn(`names unknown rule ${unknown.join(", ")}`);
    const ruleIds = ids.filter((id) => KNOWN_RULE_IDS.has(id));
    if (ruleIds.length === 0) continue;

    suppressions.push({
      path,
      ...(scope === "-line" ? { line: comment.line } : {}),
      ...(scope === "-next-line" ? { line: comment.endLine + 1 } : {}),
      ruleIds,
      reason
    });
  }
  return suppressions;
}
