import type { OpenApiRouteSpec } from "../types.js";

type Route = Pick<OpenApiRouteSpec, "method" | "path">;

/** `METHOD /path`, with Express/Fastify `:param` written as OpenAPI `{param}`. */
export function routeLabel(route: Route): string {
  const path = route.path.trim().replace(/\/+$/, "") || "/";
  return `${route.method.toUpperCase()} ${path.replace(/:([A-Za-z0-9_]+)/g, "{$1}")}`;
}

/** Key that identifies a route. OpenAPI treats paths that differ only in parameter names as one. */
export function routeMatchKey(route: Route): string {
  return routeLabel(route).replace(/\{[^{}]*\}/g, "{}");
}
