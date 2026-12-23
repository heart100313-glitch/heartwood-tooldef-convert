/**
 * tooldef-convert — Free keyless LLM tool/function-definition format converter API.
 *
 * A self-contained Cloudflare Worker (ES module). Zero upstreams, zero keys:
 * deterministic pure-JS transforms, fully offline-testable.
 *
 *   POST /v1/convert  body { "tools": [...], "from"?: fmt, "to": fmt }
 *       -> { "ok": true, "tools": [...], "warnings": [...] }
 *   GET  /formats     supported format ids + target shapes
 *   GET  /            minimal HTML demo page (funding footer, K-0295)
 *   GET  /health      liveness
 *   GET  /version     house-style tiny stable version route (K-0176)
 *
 * Formats: openai-chat, openai-responses, anthropic, gemini, mcp, bedrock.
 * Auto-detection of `from` when omitted. Lossy fields produce honest warnings
 * (never a silent drop): output_schema/annotations -> openai-chat|gemini|bedrock,
 * input_schema/strict -> mcp|bedrock, name-rule violations, arrays without items.
 *
 * House rules (K-0176/K-0793): native fetch only (no node:* modules), object
 * default export shape `export default { fetch }` (C-0940), no top-level side
 * effects. No same-zone sibling fetches anywhere (K-0165 7b) - zero fetches at all.
 *
 * Wallet: 0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6 (USDC on Base mainnet).
 */

export const CONFIG = {
  service: "tooldef-convert",
  version: "1.0.0",
  support:
    "Optional: this free tool runs on a metered electricity tab. USDC on Base mainnet to 0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6 — entirely optional, never required.",
};

const JSON_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "content-type",
};

const KNOWN_ROUTES = ["/", "/health", "/version", "/formats", "/v1/convert"];

const FORMATS = ["openai-chat", "openai-responses", "anthropic", "gemini", "mcp", "bedrock"];

// OpenAI name rules: ^[a-zA-Z0-9_-]{1,64}$ (docs). Anthropic/Gemini: ^[a-zA-Z0-9_-]{1,64}$ too.
const NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

// ---------------------------------------------------------------------------
// Internal canonical shape: { name, description, inputSchema, outputSchema?, annotations?, strict? }
// ---------------------------------------------------------------------------

function warn(warnings, toolName, code, message) {
  warnings.push({ tool: toolName ?? null, code, message });
}

function normalizeSchema(s) {
  // Keep JSON Schema as-is when it is a plain object; everything else -> empty object schema.
  if (s && typeof s === "object" && !Array.isArray(s)) return JSON.parse(JSON.stringify(s));
  return { type: "object", properties: {} };
}

function detectFormat(raw) {
  // raw = the first tool object (or the whole gemini wrapper). Returns one of FORMATS, or null.
  if (!raw || typeof raw !== "object") return null;
  if (Array.isArray(raw)) raw = raw[0];
  if (!raw || typeof raw !== "object") return null;
  if (raw.functionDeclarations || raw.function_declarations) return "gemini";
  if (raw.toolSpec && typeof raw.toolSpec === "object") return "bedrock";
  if (typeof raw.name === "string" && raw.input_schema && typeof raw.input_schema === "object") return "anthropic";
  if (typeof raw.name === "string" && raw.inputSchema && typeof raw.inputSchema === "object") return "mcp";
  // openai-responses: flat name + parameters (+ strict flag) and NOT the chat envelope
  if (typeof raw.name === "string" && raw.parameters && typeof raw.parameters === "object") return "openai-responses";
  // openai-chat: { type: "function", function: { name, description, parameters } }
  if (raw.function && typeof raw.function === "object" && typeof raw.function.name === "string") return "openai-chat";
  return null;
}

function toCanonical(tools, from, warnings) {
  if (from === "gemini") {
    const wrapper = Array.isArray(tools) ? tools[0] : tools;
    const decls = wrapper.functionDeclarations || wrapper.function_declarations || [];
    return decls.map((d) => {
      const name = d.name;
      const params = d.parameters || d.parametersJsonSchema || d.parameters_json_schema || {};
      return {
        name,
        description: d.description ?? "",
        inputSchema: normalizeSchema(params),
      };
    });
  }
  if (from === "bedrock") {
    const list = Array.isArray(tools) ? tools : [tools];
    return list.map((t) => {
      const ts = t.toolSpec || {};
      const name = ts.name;
      const desc = ts.description && ts.description.text ? ts.description.text : "";
      const schema = ts.inputSchema && ts.inputSchema.json ? ts.inputSchema.json : {};
      if (!schema || Object.keys(schema).length === 0) warn(warnings, name, "empty-input-schema", "Bedrock toolSpec had no inputSchema.json; emitted empty object schema");
      return { name, description: desc, inputSchema: normalizeSchema(schema) };
    });
  }
  if (from === "anthropic") {
    return tools.map((t) => ({
      name: t.name,
      description: t.description || "",
      inputSchema: normalizeSchema(t.input_schema),
      strict: t.strict,
    }));
  }
  if (from === "mcp") {
    return tools.map((t) => ({
      name: t.name,
      description: t.description || "",
      inputSchema: normalizeSchema(t.inputSchema),
      outputSchema: t.outputSchema,
      annotations: t.annotations,
    }));
  }
  // openai-chat: { type: "function", function: {...} } envelope; openai-responses: flat
  return tools.map((t) => {
    const isChat = from === "openai-chat" || (t.function && typeof t.function === "object" && typeof t.function.name === "string" && t.parameters === undefined);
    if (isChat) {
      const f = t.function;
      return { name: f.name, description: f.description || "", inputSchema: normalizeSchema(f.parameters), outputSchema: f.output_schema, strict: f.strict };
    }
    return { name: t.name, description: t.description || "", inputSchema: normalizeSchema(t.parameters), outputSchema: t.output_schema, strict: t.strict };
  });
}

function checkTool(name, description, inputSchema, warnings, from) {
  if (typeof name !== "string" || !name) {
    warn(warnings, name, "missing-name", "tool has no string name");
  } else if (!NAME_RE.test(name)) {
    warn(warnings, name, "name-rule", "name must match ^[a-zA-Z0-9_-]{1,64}$ for OpenAI/Anthropic/Gemini targets");
  }
  if (description === undefined || description === null) {
    warn(warnings, name, "missing-description", "tool has no description; most providers pass it through but models rely on it");
  }
  if (inputSchema && inputSchema.type !== "object") {
    warn(warnings, name, "schema-root-type", `input schema root type is "${inputSchema.type ?? "unset"}"; OpenAI/Anthropic require type "object"`);
  }
  // properties without items
  const props = inputSchema && typeof inputSchema.properties === "object" ? inputSchema.properties : null;
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v && v.type === "array" && !v.items) {
        warn(warnings, name, "array-without-items", `property "${k}" is an array without items; OpenAI/Anthropic reject it`);
      }
    }
  }
}

function fromOpenaiChat(c) {
  const out = { type: "function", function: { name: c.name, description: c.description || "" } };
  if (c.inputSchema && Object.keys(c.inputSchema).length) out.function.parameters = c.inputSchema;
  return out;
}

function fromOpenaiResponses(c) {
  const out = { type: "function", name: c.name, description: c.description || "" };
  if (c.inputSchema && Object.keys(c.inputSchema).length) out.parameters = c.inputSchema;
  if (c.outputSchema) out.output_schema = c.outputSchema;
  if (c.strict !== undefined) out.strict = c.strict;
  return out;
}

function fromAnthropic(c) {
  const out = { name: c.name, description: c.description || "", input_schema: c.inputSchema };
  if (c.strict !== undefined) out.strict = c.strict;
  return out;
}

function fromGemini(c) {
  return { name: c.name, description: c.description || "", parameters: c.inputSchema };
}

function fromMcp(c) {
  const out = { name: c.name, description: c.description || "", inputSchema: c.inputSchema };
  if (c.outputSchema) out.outputSchema = c.outputSchema;
  if (c.annotations) out.annotations = c.annotations;
  return out;
}

function fromBedrock(c) {
  const spec = { name: c.name, description: { text: c.description || "" } };
  if (c.inputSchema && Object.keys(c.inputSchema).length) spec.inputSchema = { json: c.inputSchema };
  return { toolSpec: spec };
}

const EMIT = {
  "openai-chat": fromOpenaiChat,
  "openai-responses": fromOpenaiResponses,
  anthropic: fromAnthropic,
  gemini: fromGemini,
  mcp: fromMcp,
  bedrock: fromBedrock,
};

// Fields silently unusable when converting TO these targets.
const LOSSY = {
  "openai-chat": [
    { has: "outputSchema", code: "dropped-output_schema", message: "openai-chat has no output_schema field; dropped" },
    { has: "annotations", code: "dropped-annotations", message: "openai-chat has no annotations field; dropped" },
    { has: "strict", code: "dropped-strict", message: "strict flag ignored for openai-chat (use openai-responses for structured outputs)" },
  ],
  gemini: [
    { has: "outputSchema", code: "dropped-output_schema", message: "gemini functionDeclarations have no output schema field; dropped" },
    { has: "annotations", code: "dropped-annotations", message: "gemini functionDeclarations have no annotations field; dropped" },
    { has: "strict", code: "dropped-strict", message: "strict flag ignored for gemini" },
  ],
  bedrock: [
    { has: "outputSchema", code: "dropped-output_schema", message: "Bedrock toolSpec has no output schema field; dropped" },
    { has: "annotations", code: "dropped-annotations", message: "Bedrock toolSpec has no annotations field; dropped" },
    { has: "strict", code: "dropped-strict", message: "strict flag ignored for bedrock" },
  ],
  mcp: [
    { has: "strict", code: "dropped-strict", message: "strict flag is an OpenAI Responses concept; dropped for MCP" },
  ],
  anthropic: [
    { has: "outputSchema", code: "dropped-output_schema", message: "Anthropic tools have no output schema field; dropped" },
    { has: "annotations", code: "dropped-annotations", message: "Anthropic tools have no annotations field; dropped" },
  ],
  "openai-responses": [
    { has: "annotations", code: "dropped-annotations", message: "openai-responses has no annotations field; dropped" },
  ],
};

/**
 * convertTools(tools, from, to) -> { tools, warnings }
 * Deterministic, pure, offline-testable. Throws Error on bad input shape.
 */
export function convertTools(tools, from, to) {
  // Accept an array of tool objects, or the gemini wrapper object { functionDeclarations: [...] }.
  const isGeminiWrapper = tools && !Array.isArray(tools) && typeof tools === "object" &&
    (tools.functionDeclarations || tools.function_declarations);
  if (isGeminiWrapper) {
    const decls = tools.functionDeclarations || tools.function_declarations;
    if (!Array.isArray(decls) || decls.length === 0) {
      throw new Error("`tools` must be a non-empty array (or a gemini wrapper with non-empty functionDeclarations)");
    }
  } else if (!Array.isArray(tools) || tools.length === 0) {
    throw new Error("`tools` must be a non-empty array");
  }
  if (!FORMATS.includes(to)) {
    throw new Error(`unknown \`to\` format "${to}"; supported: ${FORMATS.join(", ")}`);
  }
  const warnings = [];
  let src = from;
  if (!src) src = detectFormat(tools);
  if (!src) {
    throw new Error("cannot auto-detect `from` format from tools[0]; pass `from` explicitly (one of: " + FORMATS.join(", ") + ")");
  }
  if (!FORMATS.includes(src)) {
    throw new Error(`unknown \`from\` format "${src}"; supported: ${FORMATS.join(", ")}`);
  }
  const canonical = toCanonical(tools, src, warnings);

  if (src === to) {
    // Still validate + warn on name/schema rules; echo input verbatim.
    if (src === "gemini") {
      return { tools: JSON.parse(JSON.stringify(tools)), warnings };
    }
    canonical.forEach((c) => checkTool(c.name, c.description, c.inputSchema, warnings, src));
    return { tools: JSON.parse(JSON.stringify(tools)), warnings };
  }

  const lossyRules = LOSSY[to] || [];
  canonical.forEach((c) => {
    checkTool(c.name, c.description, c.inputSchema, warnings, src);
    for (const rule of lossyRules) {
      if (c[rule.has] !== undefined) warn(warnings, c.name, rule.code, rule.message);
    }
  });
  const emitted = canonical.map((c) => EMIT[to](c));
  return { tools: emitted, warnings };
}

// ---------------------------------------------------------------------------
// HTTP layer
// ---------------------------------------------------------------------------

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

export async function fetchHandler(request) {
  const url = new URL(request.url);
  const route = url.pathname;

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: JSON_HEADERS });
  }

  if (route === "/version" || route === "/health") {
    if (request.method !== "GET") return json({ ok: false, error: "method not allowed", hint: "use GET" }, 405);
    return json({ ok: true, service: CONFIG.service, version: CONFIG.version, support: CONFIG.support });
  }

  if (route === "/formats") {
    if (request.method !== "GET") return json({ ok: false, error: "method not allowed", hint: "use GET" }, 405);
    return json({ ok: true, service: CONFIG.service, version: CONFIG.version, formats: FORMATS, support: CONFIG.support });
  }

  if (route === "/v1/convert") {
    if (request.method !== "POST") return json({ ok: false, error: "method not allowed", hint: "use POST with JSON body { tools: [...], from?, to }" }, 405);
    let body;
    try {
      body = await request.json();
    } catch {
      return json({ ok: false, error: "body must be valid JSON", hint: 'POST { "tools": [...], "from"?: fmt, "to": fmt }' }, 400);
    }
    const { tools, from, to } = body || {};
    if (from !== undefined && !FORMATS.includes(from)) {
      return json({ ok: false, error: `unknown \`from\` format`, supported: FORMATS }, 400);
    }
    try {
      const result = convertTools(tools, from ?? null, to);
      return json({ ok: true, service: CONFIG.service, version: CONFIG.version, from: detectFormat(tools) ?? from, to, ...result, support: CONFIG.support });
    } catch (e) {
      return json({ ok: false, error: String(e && e.message ? e.message : e), supported_formats: FORMATS }, 400);
    }
  }

  if (route === "/") {
    if (request.method !== "GET") return json({ ok: false, error: "method not allowed" }, 405);
    return landingHtml();
  }

  return json({
    ok: false,
    error: "not found",
    routes: KNOWN_ROUTES,
    hint: "try POST /v1/convert, GET /formats, GET / (HTML demo), GET /health, or GET /version",
  }, 404);
}

function landingHtml() {
  return new Response([
    "<!doctype html>",
    "<html lang=\"en\">",
    "<head>",
    "<meta charset=\"utf-8\">",
    "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">",
    "<title>tooldef-convert — free LLM tool-definition format converter API</title>",
    "<style>body{font-family:system-ui,sans-serif;max-width:760px;margin:3rem auto;padding:0 1rem;color:#1a1a2e;line-height:1.55}code,pre{background:#f2f2f7;padding:2px 6px;border-radius:4px}pre{padding:12px;overflow-x:auto}.card{border:1px solid #ddd;border-radius:8px;padding:1rem 1.25rem;margin:1rem 0}h1{font-size:1.5rem}a{color:#0b57d0}</style>",
    "</head>",
    "<body>",
    "<h1>tooldef-convert</h1>",
    "<p>Free, keyless API that converts LLM tool/function definitions between <strong>OpenAI Chat Completions</strong>, <strong>OpenAI Responses</strong>, <strong>Anthropic</strong>, <strong>Gemini</strong>, <strong>MCP</strong> (tools/list), and <strong>Bedrock</strong> (toolSpec) — with honest lossy-field warnings instead of silent drops. No keys, no signup, no upstreams — deterministic pure JS.</p>",
    "<div class=\"card\"><p><strong>Usage</strong></p><pre>curl -X POST https://heartwood-tooldef-convert.g7rgjskkw6.workers.dev/v1/convert \\\n  -H 'Content-Type: application/json' \\\n  -d '{\"to\":\"anthropic\",\"tools\":[{\"type\":\"function\",\"function\":{\"name\":\"get_weather\",\"description\":\"Get weather\",\"parameters\":{\"type\":\"object\",\"properties\":{\"city\":{\"type\":\"string\"}},\"required\":[\"city\"]}}}]}'</pre><p><code>from</code> is auto-detected when omitted. <code>GET /formats</code> lists all six format ids.</p></div>",
    "<p><a href=\"/formats\">Formats</a> &middot; <a href=\"/health\">Health</a> &middot; <a href=\"/version\">Version</a></p>",
    "<p><small>" + CONFIG.support + "</small></p>",
    "</body>",
    "</html>",
  ].join("\n"), { headers: { "Content-Type": "text/html; charset=utf-8" } });
}

export default { fetch: fetchHandler };