import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { buildServer } from "../../src/infrastructure/http/app.js";

const snapshot = { repoId: "acme/api", collectedAt: "2026-12-20T12:00:00Z" };

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildServer();
});

afterAll(async () => {
  await app.close();
});

function post(route: string, payload: object): Promise<LightMyRequestResponse> {
  return app.inject({ method: "POST", url: `/api/v1/audits/${route}`, payload });
}

function issuesOf(res: LightMyRequestResponse): Array<{ path: string; message: string }> {
  return res.json().details.issues;
}

describe("HTTP API request validation", () => {
  it("rejects a misspelled ruleSetId instead of auditing against the default ruleset", async () => {
    const res = await post("run", { snapshot, rulesetId: "ddd-strict" });

    expect(res.statusCode).toBe(400);
    expect(issuesOf(res)[0]?.message).toContain("rulesetId");
  });

  it("rejects unknown keys in batch and diff requests", async () => {
    const batch = await post("batch", { items: [{ snapshot }], ruleSetId: "ddd-strict" });
    const diff = await post("diff", {
      baselineSnapshot: snapshot,
      currentSnapshot: snapshot,
      rulesetId: "ddd-strict"
    });

    expect(batch.statusCode).toBe(400);
    expect(diff.statusCode).toBe(400);
  });

  it("names the invalid field of a snapshot diff", async () => {
    const res = await post("diff", { baselineSnapshot: snapshot, currentSnapshot: { repoId: "a" } });

    expect(res.statusCode).toBe(400);
    expect(issuesOf(res).map((issue) => issue.path)).toEqual(["currentSnapshot.collectedAt"]);
  });

  it("names the missing field of a report diff", async () => {
    const report = (await post("run", { snapshot })).json();
    const res = await post("diff", { baselineReport: report });

    expect(res.statusCode).toBe(400);
    expect(issuesOf(res).map((issue) => issue.path)).toEqual(["currentReport"]);
  });

  it("diffs two reports returned by the run endpoint", async () => {
    const report = (await post("run", { snapshot })).json();
    const res = await post("diff", { baselineReport: report, currentReport: report });

    expect(res.statusCode).toBe(200);
  });

  it.each([
    ["an oversized body", 413, "application/json", JSON.stringify("x".repeat(1024 * 1024))],
    ["an unsupported media type", 415, "text/xml", "<audit/>"],
    ["malformed JSON", 400, "application/json", "{not json"]
  ])("answers %s with %i, not 500", async (_name, status, contentType, payload) => {
    const res = await app.inject({
      method: "POST",
      url: "/api/v1/audits/run",
      headers: { "content-type": contentType },
      payload
    });

    expect(res.statusCode).toBe(status);
    expect(res.headers["content-type"]).toContain("application/problem+json");
    expect(res.json()).toMatchObject({ status });
  });

  it("publishes request body schemas in the OpenAPI document", async () => {
    const { paths } = (await app.inject("/docs/json")).json();
    const bodyOf = (route: string) =>
      paths[`/api/v1/audits/${route}`].post.requestBody.content["application/json"].schema;

    expect(bodyOf("run").required).toEqual(["snapshot"]);
    expect(bodyOf("run").additionalProperties).toBe(false);
    expect(bodyOf("run").properties.snapshot.required).toEqual(["repoId", "collectedAt"]);
    expect(bodyOf("batch").properties.items.items.required).toEqual(["snapshot"]);
    expect(bodyOf("diff").anyOf.map((s: { required: string[] }) => s.required)).toEqual([
      ["baselineReport", "currentReport"],
      ["baselineSnapshot", "currentSnapshot"]
    ]);
  });
});
