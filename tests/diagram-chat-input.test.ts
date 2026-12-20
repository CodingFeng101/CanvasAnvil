import assert from "node:assert/strict";
import { test } from "node:test";
import { POST, normalizeDiagramMessages } from "../server/routes/chat";

const aiConfig = {
  textApiKey: "test-key",
  textModel: "test-model",
  textBaseUrl: "https://diagram-model.test/v1",
};

function postMessage(message: unknown) {
  return POST(new Request("http://localhost/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ aiConfig, messages: [message] }),
  }));
}

for (const [name, message] of [
  ["null content item", { content: [null] }],
  ["null parts item", { parts: [null] }],
  ["non-string text in parts", { parts: [{ type: "text", text: 123 }] }],
  ["non-string text in content", { content: [{ type: "text", text: 123 }] }],
  ["missing text in a text part", { parts: [{ type: "text" }] }],
  ["message with no content", { parts: null, content: null }],
] as const) {
  test(`Diagram chat rejects ${name} with a client error`, async (t) => {
    t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 400 }));
    const response = await postMessage({ id: "u1", role: "user", ...message });
    const body = await response.text();
    assert.equal(response.status, 400);
    assert.match(JSON.parse(body).error, /Invalid message format/);
  });
}

test("Diagram chat streams replies when the unused message field is null", async (t) => {
  const chunk = JSON.stringify({
    id: "test",
    choices: [{ index: 0, delta: { role: "assistant", content: "Test reply" }, finish_reason: "stop" }],
  });
  const modelFetch = t.mock.method(globalThis, "fetch", async () =>
    new Response(`data: ${chunk}\n\ndata: [DONE]\n\n`, {
      headers: { "content-type": "text/event-stream" },
    }),
  );

  for (const message of [
    { parts: [{ type: "text", text: "hello" }], content: null },
    { parts: null, content: "hello" },
  ]) {
    const response = await postMessage({ id: "u1", role: "user", ...message });
    assert.equal(response.status, 200);
    assert.match(await response.text(), /Test reply/);
  }
  assert.equal(modelFetch.mock.callCount(), 2);
});

test("Diagram chat keeps supported message formats when normalizing", () => {
  const image = "data:image/png;base64,QQ==";
  const normalized = normalizeDiagramMessages([
    { id: "parts", role: "user", parts: [{ type: "text", text: "in parts" }] },
    { id: "string", role: "user", content: "plain" },
    { id: "array", role: "user", content: [
      { type: "text", text: "array" },
      { type: "image_url", image_url: { url: image }, mimeType: "image/png" },
      { type: "file", url: image, mimeType: "image/png" },
    ] },
  ]);
  assert.deepEqual(normalized.map((message) => message.parts), [
    [{ type: "text", text: "in parts" }],
    [{ type: "text", text: "plain" }],
    [
      { type: "text", text: "array" },
      { type: "image", image, mimeType: "image/png" },
      { type: "image", image, mimeType: "image/png" },
    ],
  ]);
});

test("Diagram chat disables Luna reasoning when sending diagram tools", async (t) => {
  const modelFetch = t.mock.method(globalThis, "fetch", async () =>
    new Response("data: [DONE]\n\n", {
      headers: { "content-type": "text/event-stream" },
    }),
  );

  for (const [model, reasoningEffort] of [["gpt-6-luna", "none"], [aiConfig.textModel, undefined]] as const) {
    const response = await POST(new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json", "x-ai-model": model },
      body: JSON.stringify({ aiConfig, messages: [{ id: "u1", role: "user", content: "Draw a diagram" }] }),
    }));
    assert.equal(response.status, 200);
    await response.text();

    const request = JSON.parse(modelFetch.mock.calls.at(-1)?.arguments[1]?.body as string);
    assert.equal(request.model, model);
    assert.equal(request.reasoning_effort, reasoningEffort);
    assert.ok(request.tools.some((tool: { function: { name: string } }) => tool.function.name === "display_diagram"));
    assert.ok(request.tools.some((tool: { function: { name: string } }) => tool.function.name === "edit_diagram"));
  }
  assert.equal(modelFetch.mock.callCount(), 2);
});
