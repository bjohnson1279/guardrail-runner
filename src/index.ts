import {
  DiffGuardrailBaselinesUseCase,
  EvaluateBatchReposUseCase,
  RunGuardrailAuditUseCase,
  type BatchAuditResponse,
  type DiffGuardrailBaselinesInput,
  type EvaluateBatchReposInput,
  type RunGuardrailAuditInput
} from "./application/index.js";
import type { AuditDiffReport, AuditReport } from "./domain/index.js";

export * from "./domain/index.js";
export * from "./application/index.js";

const defaultRunUseCase = new RunGuardrailAuditUseCase();
const defaultDiffUseCase = new DiffGuardrailBaselinesUseCase();
const defaultBatchUseCase = new EvaluateBatchReposUseCase();

export function runGuardrailAudit(input: RunGuardrailAuditInput): AuditReport {
  return defaultRunUseCase.execute(input);
}

export function diffGuardrailBaselines(input: DiffGuardrailBaselinesInput): AuditDiffReport {
  return defaultDiffUseCase.execute(input);
}

export function evaluateBatchRepos(input: EvaluateBatchReposInput): BatchAuditResponse {
  return defaultBatchUseCase.execute(input);
}
