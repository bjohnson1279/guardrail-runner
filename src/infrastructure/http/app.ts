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
import { UnauthorizedError, requireApiKey } from "./apiKeyAuth.js";
import { buildProblemDetails } from "./problemDetails.js";
import { batchBody, diffBody, runAuditBody } from "./requestSchemas.js";
import { VERSION } from "../version.js";

export interface BuildAppOptions {
  logger?: boolean;
  /** Keys accepted as bearer tokens. Omit it to run without authentication. */
  apiKeys?: readonly string[];
  /** Serve the OpenAPI document and Swagger UI at /docs. Defaults to ENABLE_DOCS !== "false". */
  enableDocs?: boolean;
}

export type BuildServerOptions = BuildAppOptions;

const CLIENT_ERRORS: Record<number, { slug: string; title: string; code: string }> = {
  400: { slug: "bad-request", title: "Bad Request", code: "BAD_REQUEST" },
  413: { slug: "payload-too-large", title: "Payload Too Large", code: "PAYLOAD_TOO_LARGE" },
  415: {
    slug: "unsupported-media-type",
    title: "Unsupported Media Type",
    code: "UNSUPPORTED_MEDIA_TYPE"
  }
};

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const authenticate = options.apiKeys ? requireApiKey(options.apiKeys) : undefined;
  const security = authenticate ? { security: [{ apiKey: [] }] } : {};
  const enableDocs = options.enableDocs ?? process.env.ENABLE_DOCS !== "false";

  const app = Fastify({
    logger: options.logger ?? false
  });

  if (enableDocs) {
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
        ],
        ...(authenticate
          ? { components: { securitySchemes: { apiKey: { type: "http", scheme: "bearer" } } } }
          : {})
      }
    });

    await app.register(swaggerUi, {
      routePrefix: "/docs",
      uiConfig: {
        docExpansion: "list",
        deepLinking: false
      }
    });
  }

  const runAuditUseCase = new RunGuardrailAuditUseCase();
  const batchUseCase = new EvaluateBatchReposUseCase();
  const diffUseCase = new DiffGuardrailBaselinesUseCase();

  app.setErrorHandler((error, request, reply) => {
    const instance = request.url;

    if (error instanceof UnauthorizedError) {
      return reply
        .code(401)
        .header("www-authenticate", error.challenge)
        .type("application/problem+json")
        .send(
          buildProblemDetails({
            type: "https://guardrail-runner.dev/problems/unauthorized",
            title: "Unauthorized",
            status: 401,
            detail: error.message,
            instance,
            code: "UNAUTHORIZED"
          })
        );
    }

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

    const clientError = CLIENT_ERRORS[statusCode];
    if (clientError) {
      return reply
        .code(statusCode)
        .type("application/problem+json")
        .send(
          buildProblemDetails({
            type: `https://guardrail-runner.dev/problems/${clientError.slug}`,
            title: clientError.title,
            status: statusCode,
            detail: error instanceof Error ? error.message : "Malformed request payload",
            instance,
            code: clientError.code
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

      // Routes that need a key go in this scope.
      await v1.register(async (secured) => {
        if (authenticate) secured.addHook("onRequest", authenticate);
        // The use cases validate with the Zod schemas that the documented bodies come from.
        secured.setValidatorCompiler(() => () => true);

        secured.get(
          "/rulesets",
          {
            schema: {
              ...security,
              tags: ["rulesets"],
              summary: "List built-in declarative guardrail rulesets"
            }
          },
          async () => ({
            ruleSets: listBuiltInRuleSets()
          })
        );

        secured.post(
          "/audits/run",
          {
            schema: {
              ...security,
              tags: ["audits"],
              summary: "Evaluate a single repository snapshot against a guardrail ruleset",
              body: runAuditBody
            }
          },
          async (request) => {
            return runAuditUseCase.execute(request.body);
          }
        );

        secured.post(
          "/audits/batch",
          {
            schema: {
              ...security,
              tags: ["audits"],
              summary: "Evaluate a batch of repository snapshots with isolated per-repo errors",
              body: batchBody
            }
          },
          async (request) => {
            return batchUseCase.execute(request.body);
          }
        );

        secured.post(
          "/audits/diff",
          {
            schema: {
              ...security,
              tags: ["audits"],
              summary: "Diff baseline and current guardrail audit reports or snapshots",
              body: diffBody
            }
          },
          async (request) => {
            return diffUseCase.execute(request.body);
          }
        );
      });
    },
    { prefix: "/api/v1" }
  );

  return app;
}

export const buildServer = buildApp;
