import {
  GuardrailEngine,
  ValidationError,
  type AuditDiffReport
} from "../domain/index.js";
import { RunGuardrailAuditUseCase } from "./RunGuardrailAuditUseCase.js";
import {
  DiffGuardrailBaselinesRequestSchema,
  type DiffGuardrailBaselinesInput
} from "./schemas.js";

export class DiffGuardrailBaselinesUseCase {
  private readonly runAuditUseCase: RunGuardrailAuditUseCase;

  constructor(private readonly engine: GuardrailEngine = new GuardrailEngine()) {
    this.runAuditUseCase = new RunGuardrailAuditUseCase(this.engine);
  }

  public execute(input: DiffGuardrailBaselinesInput | unknown): AuditDiffReport {
    const parsed = DiffGuardrailBaselinesRequestSchema.safeParse(input);
    if (!parsed.success) {
      throw new ValidationError("Invalid guardrail diff request.", {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code
        }))
      });
    }

    const data = parsed.data;
    if ("baselineReport" in data) {
      return this.engine.diff(data.baselineReport, data.currentReport);
    }

    const baselineReport = this.runAuditUseCase.execute({
      snapshot: data.baselineSnapshot,
      ruleSetId: data.ruleSetId,
      ruleSet: data.ruleSet,
      extraAllowlist: data.extraAllowlist
    });

    const currentReport = this.runAuditUseCase.execute({
      snapshot: data.currentSnapshot,
      ruleSetId: data.ruleSetId,
      ruleSet: data.ruleSet,
      extraAllowlist: data.extraAllowlist
    });

    return this.engine.diff(baselineReport, currentReport);
  }
}
