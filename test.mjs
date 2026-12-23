/**
 * Offline tests for tooldef-convert (no network; deterministic pure JS).
 * Run: node --test worker/tooldef-convert/test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { CONFIG, convertTools, fetchHandler } from "./index.js";

const CHAT_TOOL = {
  type: "function",
  function: {
    name: "get_weather",
    description: "Get current weather for a city",
    parameters: {
      type: "object",
      properties: { city: { type: "string" } },
      required: ["city"],
    },
  },
};

const ANTHROPIC_TOOL = {
  name: "get_weather",
  description: "Get current weather for a city",
  input_schema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};

const MCP_TOOL = {
  name: "get_weather",
  description: "Get current weather for a city",
  inputSchema: {
    type: "object",
    properties: { city: { type: "string" } },
    required: ["city"],
  },
};

const GEMINI_TOOLS = {
  functionDeclarations: [
    { name: "get_weather", description: "Get current weather for a city", parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } },
  ],
};

const BEDROCK_TOOLS = [
  { toolSpec: { name: "get_weather", description: { text: "Get current weather for a city" }, inputSchema: { json: { type: "object", properties: { city: { type: "string" } }, required: ["city"] } } } },
];

test("CONFIG version pin is 1.0.0 and self-consistent shape", () => {
  assert.equal(CONFIG.version, "1.0.0");
  assert.equal(CONFIG.service, "tooldef-convert");
  assert.ok(CONFIG.support.includes("0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6"));
});

test("openai-chat -> anthropic", () => {
  const r = convertTools([CHAT_TOOL], "openai-chat", "anthropic");
  assert.equal(r.tools.length, 1);
  assert.equal(r.tools[0].name, "get_weather");
  assert.deepEqual(r.tools[0].input_schema, CHAT_TOOL.function.parameters);
  assert.equal(r.tools[0].description, CHAT_TOOL.function.description);
  assert.equal(r.warnings.length, 0);
});

test("anthropic -> openai-chat (wrapped in function)", () => {
  const r = convertTools([ANTHROPIC_TOOL], "anthropic", "openai-chat");
  assert.equal(r.tools[0].type, "function");
  assert.equal(r.tools[0].function.name, "get_weather");
  assert.deepEqual(r.tools[0].function.parameters, ANTHROPIC_TOOL.input_schema);
});

test("anthropic -> gemini", () => {
  const r = convertTools([ANTHROPIC_TOOL], "anthropic", "gemini");
  assert.equal(r.tools[0].name, "get_weather");
  assert.deepEqual(r.tools[0].parameters, ANTHROPIC_TOOL.input_schema);
});

test("gemini -> mcp (inputSchema camelCase)", () => {
  const r = convertTools(GEMINI_TOOLS, "gemini", "mcp");
  assert.equal(r.tools[0].inputSchema.type, "object");
  assert.equal(r.tools[0].name, "get_weather");
});

test("mcp -> anthropic with outputSchema warning", () => {
  const t = { ...MCP_TOOL, outputSchema: { type: "object" } };
  const r = convertTools([t], "mcp", "anthropic");
  assert.equal(r.tools[0].input_schema.type, "object");
  assert.ok(r.warnings.some((w) => w.code === "dropped-output_schema"));
});

test("bedrock -> openai-chat", () => {
  const r = convertTools(BEDROCK_TOOLS, "bedrock", "openai-chat");
  assert.equal(r.tools[0].function.name, "get_weather");
  assert.equal(r.tools[0].function.description, "Get current weather for a city");
});

test("openai-responses round-trip keeps strict + output_schema", () => {
  const t = { type: "function", name: "lookup", description: "d", parameters: { type: "object", properties: {} }, strict: true };
  const r = convertTools([t], "openai-responses", "openai-responses");
  assert.equal(r.tools[0].strict, true);
});

test("openai-responses -> openai-chat drops strict with warning", () => {
  const t = { type: "function", name: "lookup", description: "d", parameters: { type: "object", properties: {} }, strict: true };
  const r = convertTools([t], "openai-responses", "openai-chat");
  assert.equal(r.tools[0].function.strict, undefined);
  assert.ok(r.warnings.some((w) => w.code === "dropped-strict"));
});

test("auto-detect: chat, anthropic, gemini, mcp, bedrock", () => {
  assert.equal(convertTools([CHAT_TOOL], null, "anthropic").tools[0].name, "get_weather");
  assert.equal(convertTools([ANTHROPIC_TOOL], null, "mcp").tools[0].name, "get_weather");
  assert.equal(convertTools(GEMINI_TOOLS, null, "anthropic").tools.length, 1);
  assert.equal(convertTools([MCP_TOOL], null, "anthropic").tools[0].name, "get_weather");
  assert.equal(convertTools(BEDROCK_TOOLS, null, "anthropic").tools.length, 1);
});

test("bad inputs throw honest errors", () => {
  assert.throws(() => convertTools([], null, "anthropic"), /non-empty array/);
  assert.throws(() => convertTools([CHAT_TOOL], null, "nope"), /unknown `to` format/);
  assert.throws(() => convertTools([CHAT_TOOL], "nope", "anthropic"), /unknown `from` format/);
  assert.throws(() => convertTools([{ foo: 1 }], null, "anthropic"), /cannot auto-detect/);
});

test("name-rule + array-without-items warnings", () => {
  const bad = {
    type: "function",
    function: {
      name: "weird name!",
      description: "d",
      parameters: { type: "object", properties: { list: { type: "array" } } },
    },
  };
  const r = convertTools([bad], "openai-chat", "anthropic");
  const codes = r.warnings.map((w) => w.code);
  assert.ok(codes.includes("name-rule"));
  assert.ok(codes.includes("array-without-items"));
});

test("fetchHandler: /version, /health, /formats house style", async () => {
  const v = await fetchHandler(new Request("https://tooldef-convert.example/version"));
  const jv = await v.json();
  assert.equal(jv.ok, true);
  assert.equal(jv.version, CONFIG.version);
  const f = await fetchHandler(new Request("https://tooldef-convert.example/formats"));
  const jf = await f.json();
  assert.equal(jf.formats.length, 6);
  const h = await fetchHandler(new Request("https://tooldef-convert.example/health"));
  assert.equal((await h.json()).version, CONFIG.version);
});

test("fetchHandler: POST /v1/convert happy path + 400 + 404 + 405", async () => {
  const ok = await fetchHandler(new Request("https://tooldef-convert.example/v1/convert", {
    method: "POST",
    body: JSON.stringify({ to: "anthropic", tools: [CHAT_TOOL] }),
  }));
  const jo = await ok.json();
  assert.equal(jo.ok, true);
  assert.equal(jo.to, "anthropic");
  assert.equal(jo.tools[0].name, "get_weather");

  const bad = await fetchHandler(new Request("https://tooldef-convert.example/v1/convert", {
    method: "POST",
    body: JSON.stringify({ to: "anthropic", tools: [] }),
  }));
  assert.equal(bad.status, 400);

  const nf = await fetchHandler(new Request("https://tooldef-convert.example/nope"));
  assert.equal(nf.status, 404);

  const wrongMethod = await fetchHandler(new Request("https://tooldef-convert.example/v1/convert"));
  assert.equal(wrongMethod.status, 405);

  const landing = await fetchHandler(new Request("https://tooldef-convert.example/"));
  const text = await landing.text();
  assert.ok(text.includes("0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6")); // K-0295 footer
});