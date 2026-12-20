import {
  GuardrailEngine,
  PolicyInvariantError,
  ValidationError,
  type AuditReport
} from "../domain/index.js";
import { RunGuardrailAuditUseCase } from "./RunGuardrailAuditUseCase.js";
import { BatchAuditEnvelopeSchema, type EvaluateBatchReposInput } from "./schemas.js";

export type BatchRepoItemResult =
  | {
      index: number;
      repoId: string;
      status: "ok";
      report: AuditReport;
    }
  | {
      index: number;
      repoId?: string;
      status: "error";
      error: {
        code: string;
        statusCode: 400 | 422 | 500;
        message: string;
        details?: Record<string, unknown>;
      };
    };

export interface BatchAuditResponse {
  results: BatchRepoItemResult[];
  summary: {
    total: number;
    succeeded: number;
    failed: number;
    passedCount: number;
    policyFailedCount: number;
  };
}

function extractRepoId(rawItem: unknown): string | undefined {
  if (rawItem && typeof rawItem === "object" && "snapshot" in rawItem) {
    const snap = (rawItem as { snapshot?: unknown }).snapshot;
    if (snap && typeof snap === "object" && "repoId" in snap) {
      const id = (snap as { repoId?: unknown }).repoId;
      if (typeof id === "string" && id.trim().length > 0) {
        return id;
      }
    }
  }
  return undefined;
}

export class EvaluateBatchReposUseCase {
  private readonly runAuditUseCase: RunGuardrailAuditUseCase;

  constructor(engine: GuardrailEngine = new GuardrailEngine()) {
    this.runAuditUseCase = new RunGuardrailAuditUseCase(engine);
  }

  public execute(input: EvaluateBatchReposInput | unknown): BatchAuditResponse {
    const envelope = BatchAuditEnvelopeSchema.safeParse(input);
    if (!envelope.success) {
      throw new ValidationError("Invalid batch guardrail audit request.", {
        issues: envelope.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code
        }))
      });
    }

    const results: BatchRepoItemResult[] = [];
    let succeeded = 0;
    let failed = 0;
    let passedCount = 0;
    let policyFailedCount = 0;

    envelope.data.items.forEach((item, index) => {
      try {
        const report = this.runAuditUseCase.execute(item);
        succeeded++;
        if (report.summary.passed) {
          passedCount++;
        } else {
          policyFailedCount++;
        }
        results.push({
          index,
          repoId: report.repoId,
          status: "ok",
          report
        });
      } catch (err) {
        failed++;
        const repoId = extractRepoId(item);
        if (err instanceof ValidationError) {
          results.push({
            index,
            repoId,
            status: "error",
            error: {
              code: err.code,
              statusCode: 400,
              message: err.message,
              details: err.details
            }
          });
        } else if (err instanceof PolicyInvariantError) {
          results.push({
            index,
            repoId,
            status: "error",
            error: {
              code: err.code,
              statusCode: 422,
              message: err.message,
              details: err.details
            }
          });
        } else {
          results.push({
            index,
            repoId,
            status: "error",
            error: {
              code: "INTERNAL_ERROR",
              statusCode: 500,
              message: err instanceof Error ? err.message : "Unknown error"
            }
          });
        }
      }
    });

    return {
      results,
      summary: {
        total: envelope.data.items.length,
        succeeded,
        failed,
        passedCount,
        policyFailedCount
      }
    };
  }
}
