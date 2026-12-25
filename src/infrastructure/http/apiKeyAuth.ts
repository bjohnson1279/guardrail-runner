import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";

export class UnauthorizedError extends Error {
  /** Value of the `WWW-Authenticate` response header (RFC 6750). */
  public readonly challenge: string;

  constructor(message: string, tokenRejected: boolean) {
    super(message);
    this.name = "UnauthorizedError";
    this.challenge = `Bearer realm="guardrail-runner"${tokenRejected ? ', error="invalid_token"' : ""}`;
  }
}

function digestOf(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * Hook that requires `Authorization: Bearer <key>` with one of the given keys.
 *
 * Run it as `onRequest`, so that a rejected caller's body is never read.
 */
export function requireApiKey(apiKeys: readonly string[]) {
  if (apiKeys.length === 0) {
    throw new Error("apiKeys must hold at least one key; omit it to run without authentication.");
  }
  const digests = apiKeys.map(digestOf);

  return async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const token = /^Bearer +(\S+)$/i.exec(request.headers.authorization ?? "")?.[1];
    if (token === undefined) {
      request.log.warn({ auth: "denied", reason: "missing" }, "API key missing");
      throw new UnauthorizedError("Send an API key as `Authorization: Bearer <key>`.", false);
    }

    // Digests have equal lengths, which timingSafeEqual needs.
    const presented = digestOf(token);
    const match = digests.find((digest) => timingSafeEqual(digest, presented));
    if (!match) {
      request.log.warn({ auth: "denied", reason: "unknown" }, "API key rejected");
      throw new UnauthorizedError("The API key is not valid.", true);
    }
    request.log.info({ auth: "granted", keyId: match.toString("hex", 0, 4) }, "API key accepted");
  };
}
