import Fastify, { type FastifyInstance } from "fastify";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import {
  DiffGuardrailBaselinesUseCase,
  EvaluateBatchReposUseCase,
  RunGuardrailAuditUseCase
} from "../../application/index.js";
import {
  PolicyInvariantError,
  ValidationError,
  listBuiltInRuleSets
} from "../../domain/index.js";
import { buildProblemDetails } from "./problemDetails.js";
import { VERSION } from "../version.js";

export interface BuildServerOptions {
  logger?: boolean;
}

export async function buildServer(options: BuildServerOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false
  });

  await app.register(swagger, {
    openapi: {
      openapi: "3.1.0",
      info: {
        title: "guardrail-runner API",
        description:
          "Deterministic codebase guardrail and policy evaluation engine (stateless DDD architecture).",
        version: VERSION
      },
      tags: [
        { name: "system", description: "Health and metadata endpoints" },
        { name: "rulesets", description: "Declarative guardrail rule packs" },
        { name: "audits", description: "Single, batch, and diff guardrail evaluations" }
      ]
    }
  });

  await app.register(swaggerUi, {
    routePrefix: "/docs",
    uiConfig: {
      docExpansion: "list",
      deepLinking: false
    }
  });

  const runAuditUseCase = new RunGuardrailAuditUseCase();
  const batchUseCase = new EvaluateBatchReposUseCase();
  const diffUseCase = new DiffGuardrailBaselinesUseCase();

  app.setErrorHandler((error, request, reply) => {
    const instance = request.url;

    if (error instanceof ValidationError) {
      return reply
        .code(400)
        .type("application/problem+json")
        .send(
          buildProblemDetails({
            type: "https://guardrail-runner.dev/problems/validation-error",
            title: "Validation Error",
            status: 400,
            detail: error.message,
            instance,
            code: error.code,
            details: error.details
          })
        );
    }

    if (error instanceof PolicyInvariantError) {
      return reply
        .code(422)
        .type("application/problem+json")
        .send(
          buildProblemDetails({
            type: "https://guardrail-runner.dev/problems/policy-invariant-error",
            title: "Policy Invariant Violation",
            status: 422,
            detail: error.message,
            instance,
            code: error.code,
            details: error.details
          })
        );
    }

    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;

    if (statusCode === 400) {
      return reply
        .code(400)
        .type("application/problem+json")
        .send(
          buildProblemDetails({
            type: "https://guardrail-runner.dev/problems/bad-request",
            title: "Bad Request",
            status: 400,
            detail: error instanceof Error ? error.message : "Malformed request payload",
            instance,
            code: "BAD_REQUEST"
          })
        );
    }

    return reply
      .code(500)
      .type("application/problem+json")
      .send(
        buildProblemDetails({
          type: "https://guardrail-runner.dev/problems/internal-error",
          title: "Internal Server Error",
          status: 500,
          detail: "An unexpected error occurred.",
          instance,
          code: "INTERNAL_ERROR"
        })
      );
  });

  await app.register(
    async (v1) => {
      v1.get(
        "/health",
        {
          schema: {
            tags: ["system"],
            summary: "Service health check",
            response: {
              200: {
                type: "object",
                properties: {
                  status: { type: "string" },
                  service: { type: "string" },
                  version: { type: "string" },
                  timestamp: { type: "string" }
                }
              }
            }
          }
        },
        async () => ({
          status: "ok",
          service: "guardrail-runner",
          version: VERSION,
          timestamp: new Date().toISOString()
        })
      );

      v1.get(
        "/rulesets",
        {
          schema: {
            tags: ["rulesets"],
            summary: "List built-in declarative guardrail rulesets"
          }
        },
        async () => ({
          ruleSets: listBuiltInRuleSets()
        })
      );

      v1.post(
        "/audits/run",
        {
          schema: {
            tags: ["audits"],
            summary: "Evaluate a single repository snapshot against a guardrail ruleset"
          }
        },
        async (request) => {
          return runAuditUseCase.execute(request.body);
        }
      );

      v1.post(
        "/audits/batch",
        {
          schema: {
            tags: ["audits"],
            summary: "Evaluate a batch of repository snapshots with isolated per-repo errors"
          }
        },
        async (request) => {
          return batchUseCase.execute(request.body);
        }
      );

      v1.post(
        "/audits/diff",
        {
          schema: {
            tags: ["audits"],
            summary: "Diff baseline and current guardrail audit reports or snapshots"
          }
        },
        async (request) => {
          return diffUseCase.execute(request.body);
        }
      );
    },
    { prefix: "/api/v1" }
  );

  return app;
}
