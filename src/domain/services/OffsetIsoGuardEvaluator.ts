import type { GuardrailFinding, GuardrailRule, RepoSnapshot } from "../types.js";
import { normalizeRepoPath } from "../utils/pathMatch.js";
import { canonicalJson, sha256Hex } from "../utils/sha256.js";
import {
  findOffsetLessIsoTimestampsInText,
  isOffsetAwareIsoTimestamp
} from "../utils/timestamp.js";

export class OffsetIsoGuardEvaluator {
  public evaluate(snapshot: RepoSnapshot, rules: readonly GuardrailRule[]): GuardrailFinding[] {
    const rule = rules.find((r) => r.pack === "OFFSET_ISO_GUARD" && r.id === "TIME-001" && r.enabled);
    if (!rule) {
      return [];
    }

    const findings: GuardrailFinding[] = [];

    // 1. Check explicit timestamp_sample artifacts
    for (const artifact of snapshot.artifacts) {
      if (artifact.kind !== "timestamp_sample") {
        continue;
      }
      if (!isOffsetAwareIsoTimestamp(artifact.value)) {
        const filePath = normalizeRepoPath(artifact.path);
        const findingId = sha256Hex(
          canonicalJson({
            ruleId: rule.id,
            filePath,
            line: artifact.line ?? null,
            symbol: artifact.field ?? artifact.value,
            value: artifact.value
          })
        ).slice(0, 16);

        findings.push({
          findingId,
          ruleId: rule.id,
          pack: "OFFSET_ISO_GUARD",
          severity: rule.severity,
          message: `Offset-less or invalid ISO-8601 timestamp "${artifact.value}"${
            artifact.field ? ` in field "${artifact.field}"` : ""
          } at "${filePath}".`,
          filePath,
          line: artifact.line,
          symbol: artifact.field ?? artifact.value,
          remediation:
            "Append an explicit UTC designator (Z) or numeric UTC offset (±HH:MM) to all ISO-8601 timestamps.",
          metadata: {
            value: artifact.value,
            field: artifact.field
          }
        });
      }
    }

    // 2. Scan inline file content when provided
    for (const file of snapshot.files) {
      if (!file.content) {
        continue;
      }
      const filePath = normalizeRepoPath(file.path);
      const hits = findOffsetLessIsoTimestampsInText(file.content);
      for (const hit of hits) {
        const findingId = sha256Hex(
          canonicalJson({
            ruleId: rule.id,
            filePath,
            line: hit.line,
            value: hit.value
          })
        ).slice(0, 16);

        findings.push({
          findingId,
          ruleId: rule.id,
          pack: "OFFSET_ISO_GUARD",
          severity: rule.severity,
          message: `Offset-less ISO-8601 literal "${hit.value}" found in "${filePath}" at line ${hit.line}.`,
          filePath,
          line: hit.line,
          symbol: hit.value,
          remediation:
            "Replace offset-less ISO-8601 literals with explicit UTC (Z) or offset-aware (±HH:MM) timestamps.",
          metadata: { value: hit.value }
        });
      }
    }

    return findings;
  }
}
