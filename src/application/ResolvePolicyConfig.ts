import { z } from "zod";
import {
  DEFAULT_RULES,
  PolicyInvariantError,
  ValidationError,
  getBuiltInRuleSet,
  type GuardrailRule,
  type GuardrailRuleSet
} from "../domain/index.js";
import {
  AllowlistEntrySchema,
  GuardrailRuleSetSchema,
  RulePackIdSchema,
  SeveritySchema
} from "./schemas.js";

export const RuleOverrideSchema = z
  .object({
    severity: SeveritySchema.optional(),
    enabled: z.boolean().optional(),
    options: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

/**
 * Policy file shape (e.g. `guardrail.config.json`).
 *
 * A policy either extends a built-in ruleset and overrides parts of it, or
 * (when `rules` is an array) is a complete `GuardrailRuleSet`.
 */
export const GuardrailPolicyConfigSchema = z
  .object({
    $schema: z.string().optional(),
    extends: z.string().min(1).optional(),
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    version: z.string().min(1).optional(),
    packs: z.array(RulePackIdSchema).min(1).optional(),
    rules: z.record(z.string(), RuleOverrideSchema).optional(),
    allowlist: z.array(AllowlistEntrySchema).optional(),
    failOnSeverity: SeveritySchema.optional()
  })
  .strict();

export type GuardrailPolicyConfig = z.input<typeof GuardrailPolicyConfigSchema>;

function issuesOf(error: z.ZodError): Array<{ path: string; message: string; code: string }> {
  return error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
    code: issue.code
  }));
}

function cloneRule(rule: GuardrailRule): GuardrailRule {
  return { ...rule, options: rule.options ? { ...rule.options } : undefined };
}

/**
 * Turns a policy file into the effective `GuardrailRuleSet`.
 *
 * @param raw parsed JSON from the policy file
 * @param defaultExtends built-in ruleset to extend when the policy names none
 */
export function resolvePolicyConfig(raw: unknown, defaultExtends = "standard"): GuardrailRuleSet {
  if (raw && typeof raw === "object" && Array.isArray((raw as { rules?: unknown }).rules)) {
    const full = GuardrailRuleSetSchema.safeParse(raw);
    if (!full.success) {
      throw new ValidationError("Invalid guardrail policy file (full ruleset form).", {
        issues: issuesOf(full.error)
      });
    }
    return full.data;
  }

  const parsed = GuardrailPolicyConfigSchema.safeParse(raw);
  if (!parsed.success) {
    throw new ValidationError("Invalid guardrail policy file.", { issues: issuesOf(parsed.error) });
  }
  const config = parsed.data;
  const base = getBuiltInRuleSet(config.extends ?? defaultExtends);

  const packs = config.packs ?? base.packs;
  const packSet = new Set(packs);
  const baseRulesById = new Map(base.rules.map((r) => [r.id, r]));
  const rules: GuardrailRule[] = DEFAULT_RULES.filter((r) => packSet.has(r.pack)).map((r) =>
    cloneRule(baseRulesById.get(r.id) ?? r)
  );

  const rulesById = new Map(rules.map((r) => [r.id, r]));
  for (const [ruleId, override] of Object.entries(config.rules ?? {})) {
    const rule = rulesById.get(ruleId);
    if (!rule) {
      throw new PolicyInvariantError(
        `Policy overrides rule "${ruleId}", which is not part of the active packs (${packs.join(", ")}).`,
        { ruleId, packs, availableRules: rules.map((r) => r.id) }
      );
    }
    if (override.severity) rule.severity = override.severity;
    if (override.enabled !== undefined) rule.enabled = override.enabled;
    if (override.options) rule.options = { ...(rule.options ?? {}), ...override.options };
  }

  return {
    id: config.id ?? base.id,
    name: config.name ?? base.name,
    version: config.version ?? base.version,
    packs: [...packs],
    rules,
    allowlist: [...base.allowlist, ...(config.allowlist ?? [])],
    failOnSeverity: config.failOnSeverity ?? base.failOnSeverity
  };
}
