import { z } from "zod";
import {
  BatchAuditEnvelopeSchema,
  DiffGuardrailBaselinesRequestSchema,
  RunGuardrailAuditRequestSchema
} from "../../application/index.js";

/** JSON Schema of what a client sends, so fields with a default are optional. */
function bodySchemaOf(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...body } = z.toJSONSchema(schema, { io: "input" });
  return body;
}

export const runAuditBody = bodySchemaOf(RunGuardrailAuditRequestSchema);
export const diffBody = bodySchemaOf(DiffGuardrailBaselinesRequestSchema);

// The envelope leaves items unchecked, since an invalid one only fails its own result.
export const batchBody = bodySchemaOf(
  BatchAuditEnvelopeSchema.extend({ items: z.array(RunGuardrailAuditRequestSchema).min(1) })
);
