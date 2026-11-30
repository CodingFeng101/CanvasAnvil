import assert from "node:assert/strict";
import { test } from "node:test";
import { POST, normalizeDiagramMessages } from "../server/routes/chat";

const aiConfig = { textApiKey: "test-key", textModel: "test-model" };

for (const [name, message] of [
  ["null content item", { id: "u1", role: "user", content: [null] }],
  ["null parts item", { id: "u1", role: "user", parts: [null] }],
] as const) {
  test(`Diagram chat rejects a ${name} with a client error`, async () => {
    const response = await POST(new Request("http://localhost/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ aiConfig, messages: [message] }),
    }));
    assert.equal(response.status, 400);
    const body = await response.json();
    assert.match(body.error, /Invalid message format/);
  });
}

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
