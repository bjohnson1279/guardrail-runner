import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createGuardrailMcpServer } from "../../src/infrastructure/mcp/mcpServer.js";

describe("Read-Only MCP Server", () => {
  let client: Client;
  let closeAll: () => Promise<void>;

  beforeAll(async () => {
    const server = createGuardrailMcpServer();
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: "guardrail-test-client", version: "0.1.0" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    closeAll = async () => {
      await client.close();
      await server.close();
    };
  });

  afterAll(async () => {
    await closeAll();
  });

  it("exposes list_guardrail_rules, audit_repo_snapshot, and diff_guardrail_runs with read-only annotations", async () => {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    expect(names).toEqual(["audit_repo_snapshot", "diff_guardrail_runs", "list_guardrail_rules"]);

    for (const tool of tools) {
      expect(tool.annotations?.readOnlyHint).toBe(true);
      expect(tool.annotations?.destructiveHint).toBe(false);
    }
  });

  it("executes all three read-only MCP tools deterministically", async () => {
    const rulesRes = await client.callTool({
      name: "list_guardrail_rules",
      arguments: { ruleSetId: "ddd-strict" }
    });
    const rulesText = (rulesRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    expect(JSON.parse(rulesText).ruleSets[0].id).toBe("ddd-strict");

    const auditRes = await client.callTool({
      name: "audit_repo_snapshot",
      arguments: {
        ruleSetId: "ddd-strict",
        snapshot: {
          repoId: "acme/mcp-demo",
          collectedAt: "2026-12-20T12:00:00Z",
          files: [],
          imports: [{ sourceFile: "src/domain/Bad.ts", targetSpecifier: "node:fs", line: 1 }],
          artifacts: []
        }
      }
    });
    const auditText = (auditRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    const auditReport = JSON.parse(auditText);
    expect(auditReport.summary.passed).toBe(false);
    expect(auditReport.findings).toHaveLength(1);

    const diffRes = await client.callTool({
      name: "diff_guardrail_runs",
      arguments: {
        ruleSetId: "ddd-strict",
        baselineSnapshot: {
          repoId: "acme/mcp-demo",
          collectedAt: "2026-12-19T12:00:00Z",
          files: [],
          imports: [{ sourceFile: "src/domain/Bad.ts", targetSpecifier: "node:fs", line: 1 }],
          artifacts: []
        },
        currentSnapshot: {
          repoId: "acme/mcp-demo",
          collectedAt: "2026-12-20T12:00:00Z",
          files: [],
          imports: [],
          artifacts: []
        }
      }
    });
    const diffText = (diffRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
    const diffReport = JSON.parse(diffText);
    expect(diffReport.resolvedFindings).toHaveLength(1);
    expect(diffReport.regressionDetected).toBe(false);
  });
});
