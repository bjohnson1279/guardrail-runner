import {
  GuardrailEngine,
  ValidationError,
  getBuiltInRuleSet,
  type AuditReport,
  type GuardrailRuleSet
} from "../domain/index.js";
import { RunGuardrailAuditRequestSchema, type RunGuardrailAuditInput } from "./schemas.js";

export class RunGuardrailAuditUseCase {
  constructor(private readonly engine: GuardrailEngine = new GuardrailEngine()) {}

  public execute(input: RunGuardrailAuditInput | unknown): AuditReport {
    const parsed = RunGuardrailAuditRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError("Invalid guardrail audit request.", {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code
        }))
      });
    }

    const { snapshot, ruleSetId, ruleSet, extraAllowlist } = parsed.data;
    const baseRuleSet: GuardrailRuleSet = ruleSet ?? getBuiltInRuleSet(ruleSetId ?? "standard");
    const effectiveRuleSet: GuardrailRuleSet =
      extraAllowlist && extraAllowlist.length > 0
        ? {
            ...baseRuleSet,
            allowlist: [...baseRuleSet.allowlist, ...extraAllowlist]
          }
        : baseRuleSet;

    return this.engine.evaluate(snapshot, effectiveRuleSet);
  }
}
