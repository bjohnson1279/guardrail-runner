import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCli } from "../../src/infrastructure/cli/cli.js";
import { collectSnapshotFromDirectory } from "../../src/infrastructure/cli/snapshotCollector.js";

type Files = Record<string, string>;

const EMPTY_SPEC = "openapi: 3.0.0\npaths: {}\n";

function makeRepo(files: Files): string {
  const root = mkdtempSync(join(tmpdir(), "gr-contract-"));
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  return root;
}

function collect(files: Files) {
  const warnings: string[] = [];
  const { artifacts } = collectSnapshotFromDirectory(makeRepo(files), {
    onWarning: (w) => warnings.push(w)
  });
  const routesOf = (kind: "code_routes" | "openapi_spec"): string[] =>
    artifacts
      .flatMap((a) => (a.kind === kind ? a.routes : []))
      .map((r) => `${r.method} ${r.path}`)
      .sort();
  return { artifacts, warnings, code: routesOf("code_routes"), spec: routesOf("openapi_spec") };
}

/** Code routes found when the repo also holds an OpenAPI file that documents nothing. */
const codeRoutes = (files: Files): string[] =>
  collect({ "openapi.yaml": EMPTY_SPEC, ...files }).code;

async function scan(files: Files, ...args: string[]) {
  let out = "";
  let err = "";
  const root = makeRepo(files);
  const code = await runCli(
    ["--repo", root, "--ruleset", "api-contract", "--format", "json", ...args.map((a) => a.replace("$ROOT", root))],
    { stdout: (t) => (out += t), stderr: (t) => (err += t) }
  );
  const findings = out
    ? (JSON.parse(out) as { findings: { ruleId: string; symbol: string; line?: number }[] }).findings
    : [];
  return { code, err, findings, summary: findings.map((f) => `${f.ruleId} ${f.symbol}`) };
}

describe("OpenAPI spec collection", () => {
  it("reads routes from YAML and JSON specs and ignores other documents", () => {
    const { spec } = collect({
      "docs/openapi.yaml": "openapi: 3.1.0\npaths:\n  /users/{id}:\n    parameters: []\n    get: {}\n    delete: {}\n",
      "swagger.json": JSON.stringify({ swagger: "2.0", paths: { "/pets": { post: {} } } }),
      "package.json": JSON.stringify({ name: "x", dependencies: { openapi: "3.0.0" } }),
      "ci.yml": "jobs: {}\n"
    });
    expect(spec).toEqual(["DELETE /users/{id}", "GET /users/{id}", "POST /pets"]);
  });

  it("collects nothing when the repo has no spec", () => {
    const { artifacts } = collect({
      "app.js": "const app = require('express')(); app.get('/a', h);"
    });
    expect(artifacts).toEqual([]);
  });

  it("ignores specs and routes in test directories", () => {
    const { artifacts } = collect({
      "tests/fixtures/openapi.yaml": "openapi: 3.0.0\npaths:\n  /x:\n    get: {}\n"
    });
    expect(artifacts).toEqual([]);
    expect(
      codeRoutes({ "src/app.test.js": "const app = require('express')(); app.get('/a', h);" })
    ).toEqual([]);
    expect(
      codeRoutes({ "examples/app.js": "const app = require('express')(); app.get('/a', h);" })
    ).toEqual([]);
  });

  it("follows path item references into other files but not outside the repo", () => {
    const { spec, warnings } = collect({
      "api/openapi.yaml":
        "openapi: 3.0.0\npaths:\n  /a:\n    $ref: './paths/a.yaml'\n  /b:\n    $ref: './paths/all.yaml#/b~1item'\n  /c:\n    $ref: '../../../etc/c.yaml'\n",
      "api/paths/a.yaml": "get: {}\n",
      "api/paths/all.yaml": "b/item:\n  post: {}\n"
    });
    expect(spec).toEqual(["GET /a", "POST /b"]);
    expect(warnings.join()).toContain("/c");
  });

  it("warns about a spec that cannot be parsed", () => {
    const { warnings } = collect({ "openapi.yaml": "openapi: 3.0.0\npaths: {a: [\n" });
    expect(warnings.join()).toContain("openapi.yaml");
  });

  it("applies the server base path only when the code routes include it", () => {
    const spec = "openapi: 3.0.0\nservers:\n  - url: https://x.test/v1\npaths:\n  /users:\n    get: {}\n";
    const app = (path: string): string => `const app = require('express')(); app.get('${path}', h);`;
    expect(collect({ "openapi.yaml": spec, "app.js": app("/v1/users") }).spec).toEqual(["GET /v1/users"]);
    expect(collect({ "openapi.yaml": spec, "app.js": app("/users") }).spec).toEqual(["GET /users"]);
  });
});

describe("Express route collection", () => {
  it("finds direct, chained, array and constant paths", () => {
    expect(
      codeRoutes({
        "app.ts": `import express from "express";
          const app = express();
          const BASE = "/api";
          app.get("/a", h).post("/b", h);
          app.route("/c").get(h).put(h);
          app.delete(["/d", "/e"], auth, h);
          app.patch(\`\${BASE}/f/:id\`, h);
          app.get(BASE + "/g", h);
          app.get("/h/:id(\\\\d+)", h);`
      })
    ).toEqual([
      "DELETE /d",
      "DELETE /e",
      "GET /a",
      "GET /api/g",
      "GET /c",
      "GET /h/{id}",
      "PATCH /api/f/{id}",
      "POST /b",
      "PUT /c"
    ]);
  });

  it("does not mistake settings, HTTP clients, comments, regexes or catch-alls for routes", () => {
    expect(
      codeRoutes({
        "app.js": `const express = require("express"); const axios = require("axios");
          const app = express();
          app.get("env"); axios.get("/remote", {}); cache.get("/key", 1);
          // app.get("/comment", h);
          app.get(/regex/, h); app.get("*", h);
          function call(app) { app.get("/shadowed", h); }`
      })
    ).toEqual([]);
  });

  it("follows routers mounted across files (ESM, nested, factory)", () => {
    expect(
      codeRoutes({
        "src/app.ts": `import express from "express";
          import { api } from "./routes/index.js";
          import createHealth from "./health";
          const app = express();
          app.use(express.json());
          app.use("/api", auth, api);
          app.use(createHealth());`,
        "src/routes/index.ts": `export { apiRouter as api } from "./api.js";`,
        "src/routes/api.ts": `import { Router } from "express"; import users from "./users.js";
          export const apiRouter: Router = Router();
          apiRouter.use("/users", users);`,
        "src/routes/users.ts": `import { Router } from "express";
          const router = Router({ mergeParams: true });
          router.get("/", h); router.get("/:id", h);
          export default router;`,
        "src/health.ts": `import express from "express";
          export default function createHealth() { const r = express.Router(); r.get("/health", h); return r; }`
      })
    ).toEqual(["GET /api/users", "GET /api/users/{id}", "GET /health"]);
  });

  it("follows CommonJS routers and functions that receive the app", () => {
    expect(
      codeRoutes({
        "app.js": `const express = require("express"); const { orders } = require("./orders");
          const app = express();
          app.use("/users", require("./users")); app.use("/orders", orders);
          require("./extra")(app);`,
        "users.js": `const router = require("express").Router(); router.post("/", h); module.exports = router;`,
        "orders.js": `const { Router } = require("express"); const orders = Router(); orders.get("/", h); module.exports = { orders };`,
        "extra.js": `module.exports = function (server) { server.get("/extra", h); };`
      })
    ).toEqual(["GET /extra", "GET /orders", "POST /users"]);
  });

  it("follows an app or router kept on `this`", () => {
    expect(
      codeRoutes({
        "server.ts": `import express, { Application } from "express"; import { UserRoutes } from "./users";
          export class Server {
            private app: Application;
            constructor() { this.app = express(); this.app.get("/health", h); this.mount(); }
          }`
      })
    ).toEqual(["GET /health"]);
  });

  it("applies every prefix a router is mounted at, and optional parameters", () => {
    expect(
      codeRoutes({
        "app.js": `const express = require("express"); const app = express(); const r = express.Router();
          r.get("/x/:id?", h);
          app.use(["/v1", "/v2"], r);`
      })
    ).toEqual(["GET /v1/x", "GET /v1/x/{id}", "GET /v2/x", "GET /v2/x/{id}"]);
  });

  it("does not mistake middleware for a mount path", () => {
    expect(
      codeRoutes({
        "app.js": `const express = require("express"); const cors = require("cors");
          const app = express(); const a = express.Router(); const b = express.Router();
          function auth(req, res, next) { next(); }
          a.get("/a", h); b.get("/b", h);
          app.use(cors(), a); app.use(auth, b);`
      })
    ).toEqual(["GET /a", "GET /b"]);
  });

  it("evaluates a function's result once, however many calls lead to it", () => {
    const steps = Array.from(
      { length: 40 },
      (_, i) => `function f${i}(x) { if (x) return f${i + 1}(0); return f${i + 1}(1); }`
    );
    expect(
      codeRoutes({
        "app.js": `const app = require("express")(); ${steps.join("\n")}
          function f40() { return unknown; }
          app.use(f0()); app.get("/a", h);`
      })
    ).toEqual(["GET /a"]);
  });

  it("survives import cycles", () => {
    expect(
      codeRoutes({
        "a.js": `import { b } from "./b.js"; import express from "express";
          export const app = express(); app.use("/b", b); export const a = b;`,
        "b.js": `import { a, app } from "./a.js"; import { Router } from "express";
          export const b = Router(); b.get("/x", h); b.use("/again", b); app.get("/direct", h);`
      })
    ).toEqual(["GET /b/x", "GET /direct"]);
  });

  it("skips routes whose prefix is unknown, and says so", () => {
    const { code, warnings } = collect({
      "openapi.yaml": EMPTY_SPEC,
      "app.js": `const express = require("express"); const app = express(); const r = express.Router();
        app.use(process.env.PREFIX, r);
r.get("/x", h);`,
      "lost.js": `const r = require("express").Router(); r.get("/y", h);`
    });
    expect(code).toEqual([]);
    expect(warnings.join()).toContain("app.js:3");
    expect(warnings.join()).toContain("lost.js:1");
  });

  it("matches app.all against whichever methods are documented", async () => {
    const app = `const app = require("express")(); app.all("/a", h); app.all("/b", h);`;
    const { summary } = await scan({
      "openapi.yaml": "openapi: 3.0.0\npaths:\n  /a:\n    get: {}\n    post: {}\n",
      "app.js": app
    });
    expect(summary).toEqual(["SCHEMA-001 ANY /b"]);
  });
});

describe("Fastify route collection", () => {
  it("finds shorthand and full route declarations, with generics", () => {
    expect(
      codeRoutes({
        "app.ts": `import Fastify from "fastify";
          export async function build() {
            const app = Fastify({ logger: true }).withTypeProvider<ZodTypeProvider>();
            app.get<{ Params: { id: string }; Reply: Foo }>("/a/:id", async () => 1);
            app.route({ method: ["GET", "POST"], url: "/b", handler: h });
            app.route({ method: "PUT", url: "/c", schema: { url: "/no" }, handler: h });
            return app;
          }`
      })
    ).toEqual(["GET /a/{id}", "GET /b", "POST /b", "PUT /c"]);
  });

  it("applies register prefixes for inline, imported and wrapped plugins", () => {
    expect(
      codeRoutes({
        "app.ts": `import Fastify from "fastify"; import users from "./users.js"; import { orders } from "./orders.js";
          const app = Fastify();
          app.register(users, { prefix: "/v1/users" });
          app.register(import("./lazy.js"), { prefix: "/lazy" });
          await app.register(async (scope) => { scope.get("/in", h); scope.register(orders); }, { prefix: "/v2" });`,
        "users.ts": `const users: FastifyPluginAsync = async (app, opts) => { app.get("/", h); };
          export default users;`,
        "orders.ts": `import fp from "fastify-plugin";
          export const orders = fp(async function (f: FastifyInstance): Promise<void> { f.post("/orders", h); });`,
        "lazy.ts": `export default async function (app: FastifyInstance) { app.get("/x", h); }`
      })
    ).toEqual(["GET /lazy/x", "GET /v1/users", "GET /v2/in", "POST /v2/orders"]);
  });
});

describe("Laravel route collection", () => {
  it("prefixes routes/api.php with /api and ignores web routes", () => {
    expect(
      codeRoutes({
        "routes/web.php": "<?php Route::get('/home', X::class);",
        "routes/api.php": `<?php
          use Illuminate\\Support\\Facades\\Route;
          Route::get('/users/{user:slug}', [UserController::class, 'show'])->name('users.show');
          Route::match(['get', 'post'], 'search', S::class);
          Route::middleware('auth')->prefix('v1')->group(function () {
              Route::post('/orders', O::class);
              Route::group(['prefix' => 'admin', 'middleware' => ['x']], function () {
                  Route::delete('orders/{id?}', O::class);
              });
          });
          // Route::get('/comment', X::class);`
      })
    ).toEqual([
      "DELETE /api/v1/admin/orders",
      "DELETE /api/v1/admin/orders/{id}",
      "GET /api/search",
      "GET /api/users/{user}",
      "POST /api/search",
      "POST /api/v1/orders"
    ]);
  });

  it("expands resource routes", () => {
    expect(
      codeRoutes({
        "routes/api.php": `<?php
          Route::apiResource('photos.comments', C::class)->only(['index', 'show']);
          Route::apiResources(['posts' => P::class]);
          Route::resource('tags', T::class)->except('create', 'edit', 'update', 'destroy');`
      })
    ).toEqual([
      "DELETE /api/posts/{post}",
      "GET /api/photos/{photo}/comments",
      "GET /api/photos/{photo}/comments/{comment}",
      "GET /api/posts",
      "GET /api/posts/{post}",
      "GET /api/tags",
      "GET /api/tags/{tag}",
      "POST /api/posts",
      "POST /api/tags",
      "PUT /api/posts/{post}"
    ]);
  });

  it("reads the api prefix and extra route files from bootstrap/app.php", () => {
    expect(
      codeRoutes({
        "bootstrap/app.php": `<?php return Application::configure()->withRouting(
            web: __DIR__.'/../routes/web.php',
            api: __DIR__.'/../routes/api.php',
            apiPrefix: 'rest',
            then: function () {
                Route::middleware('api')->prefix('hooks')->group(base_path('routes/hooks.php'));
                Route::middleware('web')->group(base_path('routes/admin.php'));
            })->create();`,
        "routes/api.php": "<?php Route::get('a', A::class); require __DIR__.'/api/v2.php';",
        "routes/api/v2.php": "<?php Route::get('b', B::class);",
        "routes/hooks.php": "<?php Route::post('stripe', S::class);",
        "routes/admin.php": "<?php Route::get('dash', D::class);"
      })
    ).toEqual(["GET /rest/a", "GET /rest/b", "POST /hooks/stripe"]);
  });

  it("takes the prefix a RouteServiceProvider gives routes/api.php", () => {
    expect(
      codeRoutes({
        "app/Providers/RouteServiceProvider.php": `<?php class R { public function boot() { $this->routes(function () {
            Route::middleware('api')->prefix('api/v3')->group(base_path('routes/api.php')); }); } }`,
        "routes/api.php": "<?php Route::get('a', A::class);"
      })
    ).toEqual(["GET /api/v3/a"]);
  });

  it("skips routes under a computed prefix, and says so", () => {
    const { code, warnings } = collect({
      "openapi.yaml": EMPTY_SPEC,
      "routes/api.php": "<?php Route::prefix(config('p'))->group(function () {\nRoute::get('a', A::class); });"
    });
    expect(code).toEqual([]);
    expect(warnings.join()).toContain("routes/api.php:2");
  });
});

describe("directory scan drift findings", () => {
  const SPEC = `openapi: 3.0.0
paths:
  /users/{userId}:
    get: {}
  /gone:
    get: {}
components:
  schemas:
    User:
      allOf:
        - $ref: '#/components/schemas/Base'
        - properties: { email: {} }
    Base:
      properties: { id: {} }
    Role:
      enum: [a]
`;

  it("reports undocumented and unimplemented routes, ignoring parameter names", async () => {
    const result = await scan({
      "openapi.yaml": SPEC,
      "app.js": `const app = require("express")();
app.get("/users/:id", h);
app.post("/users", h);`
    });
    expect(result.summary).toEqual(["SCHEMA-001 POST /users", "SCHEMA-002 GET /gone"]);
    expect(result.findings[0]?.line).toBe(3);
    expect(result.code).toBe(1);
  });

  it("compares Zod objects with the component of the same name", async () => {
    const { summary } = await scan({
      "openapi.yaml": SPEC,
      "schemas.ts": `import { z } from "zod";
        export const UserSchema = z.object({ id: z.string(), "name": z.object({ first: z.string() }) }).strict();
        export const Base = z.object({ id: z.string() });
        export const Env = z.object({ PORT: z.string() });
        export const RoleSchema = z.object({ a: z.string() });`
    });
    expect(summary).toEqual(["SCHEMA-003 User"]);
  });

  it("leaves out Zod objects whose fields are not all visible", async () => {
    const { summary } = await scan({
      "openapi.yaml": SPEC,
      "schemas.ts": `import { z } from "zod";
        export const User = z.object({ ...base, name: z.string() });
        export const UserSchema = z.object({ name: z.string() }).extend({ x: z.string() });`
    });
    expect(summary).toEqual([]);
  });

  it("uses only the spec named by --openapi", async () => {
    const files = {
      "vendor-api.yaml": "openapi: 3.0.0\npaths:\n  /theirs:\n    get: {}\n",
      "ours.yaml": "openapi: 3.0.0\npaths:\n  /a:\n    get: {}\n",
      "app.js": `const app = require("express")(); app.get("/a", h);`
    };
    expect((await scan(files)).summary).toEqual(["SCHEMA-002 GET /theirs"]);
    expect((await scan(files, "--openapi", "$ROOT/ours.yaml")).summary).toEqual([]);
    expect((await scan(files, "--openapi", "$ROOT/nope.yaml")).code).toBe(2);
    expect((await scan(files, "--openapi", "$ROOT/app.js")).code).toBe(2);
    const io = { stdout: () => undefined, stderr: () => undefined };
    expect(await runCli(["--manifest", "x.json", "--openapi", "y.yaml"], io)).toBe(2);
  });

  it("prints skipped routes as a warning on stderr", async () => {
    const { err } = await scan({
      "openapi.yaml": EMPTY_SPEC,
      "lost.js": `const r = require("express").Router(); r.get("/y", h);`
    });
    expect(err).toContain("guardrail-runner warning:");
    expect(err).toContain("lost.js:1");
  });
});
