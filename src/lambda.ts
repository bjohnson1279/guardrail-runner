import awsLambdaFastify from "@fastify/aws-lambda";
import { buildApp } from "./api/app.js";
import { readRequiredApiKeys } from "./infrastructure/http/serverConfig.js";

type LambdaProxy = ReturnType<typeof awsLambdaFastify>;

let cachedProxyPromise: Promise<LambdaProxy> | undefined;

function getProxy(): Promise<LambdaProxy> {
  if (!cachedProxyPromise) {
    const apiKeys = readRequiredApiKeys(process.env);
    cachedProxyPromise = buildApp({ logger: false, enableDocs: false, apiKeys }).then((app) =>
      awsLambdaFastify(app)
    );
  }
  return cachedProxyPromise;
}

export async function handler(
  event: unknown,
  context: unknown,
  callback?: unknown
): Promise<unknown> {
  const proxy = await getProxy();
  return proxy(event as never, context as never, callback as never);
}
