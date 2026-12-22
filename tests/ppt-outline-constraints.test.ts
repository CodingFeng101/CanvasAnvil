import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

/**
 * The outline request is a model call like any other PPT request, so the
 * user's standing instructions (Settings → Memory, global rules) must ride
 * along in its system message.
 */

const originalFetch = globalThis.fetch;
const g = globalThis as any;
let bodies: any[] = [];

function install(entries: Record<string, string>) {
  const data = new Map(Object.entries(entries));
  g.window = g;
  g.localStorage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

beforeEach(() => {
  bodies = [];
  install({
    unified_ai_workspace_config: JSON.stringify({ apiKey: "k", baseUrl: "https://example.test/v1", systemPrompt: "GLOBAL-RULE" }),
    "CanvasAnvil-global-constraints-ppt": "PPT-MEMORY-RULE",
  });
  const pages = JSON.stringify({ pages: [{ title: "你是谁 封面", content: "x" }] });
  g.fetch = async (_url: any, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ content: pages }),
    } as Response;
  };
});

afterEach(() => {
  g.fetch = originalFetch;
  delete g.window;
  delete g.localStorage;
});

test("outline generation sends the PPT memory and global rules in its system message", async () => {
  const { pptService } = await import("../client/workspaces/ppt/lib/ppt-service");
  await pptService.generateOutline("季度汇报", "zh").catch(() => undefined);
  assert.equal(bodies.length, 1);
  const system = bodies[0].messages.filter((m: any) => m.role === "system").map((m: any) => String(m.content)).join("\n");
  assert.match(system, /PPT-MEMORY-RULE/);
  assert.match(system, /GLOBAL-RULE/);
});
