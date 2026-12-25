import {
  GuardrailEngine,
  ValidationError,
  type AuditDiffReport
} from "../domain/index.js";
import { RunGuardrailAuditUseCase } from "./RunGuardrailAuditUseCase.js";
import {
  DiffReportsRequestSchema,
  DiffSnapshotsRequestSchema,
  type DiffGuardrailBaselinesInput
} from "./schemas.js";

function comparesReports(input: unknown): boolean {
  return (
    typeof input === "object" &&
    input !== null &&
    ("baselineReport" in input || "currentReport" in input)
  );
}

export class DiffGuardrailBaselinesUseCase {
  private readonly runAuditUseCase: RunGuardrailAuditUseCase;

  constructor(private readonly engine: GuardrailEngine = new GuardrailEngine()) {
    this.runAuditUseCase = new RunGuardrailAuditUseCase(this.engine);
  }

  public execute(input: DiffGuardrailBaselinesInput | unknown): AuditDiffReport {
    // Parsed as one form, not as the union, whose errors do not name the invalid field.
    const parsed = comparesReports(input)
      ? DiffReportsRequestSchema.safeParse(input)
      : DiffSnapshotsRequestSchema.safeParse(input);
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
