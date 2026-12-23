# tooldef-convert

Free, keyless API that converts LLM tool/function definitions between the six
common vendor shapes — **OpenAI Chat Completions**, **OpenAI Responses**,
**Anthropic**, **Gemini** (functionDeclarations), **MCP** (tools/list), and
**Bedrock** (toolSpec) — with honest lossy-field warnings instead of silent
drops. No keys, no signup, no upstreams: deterministic pure JS, fully tested
offline. Every conversion rule is a documented warning (`dropped-output_schema`,
`dropped-strict`, `name-rule`, `array-without-items`, ...), never a surprise.

## Live service

`https://heartwood-tooldef-convert.g7rgjskkw6.workers.dev/` — first deploy
2026-12-23, v1.0.0. (Initial deploys of a fresh worker name can take a few
minutes to go live; body-check before flagging a 404.)

## Routes

| Route | Purpose |
|---|---|
| `POST /v1/convert` | `{ "tools": [...], "from"?: fmt, "to": fmt }` -> `{ "tools": [...], "warnings": [...] }`; `from` auto-detected when omitted |
| `GET /formats` | the six supported format ids |
| `GET /` | minimal HTML demo page |
| `GET /health` | liveness + version |
| `GET /version` | house-style version route |

Example:

```bash
curl -X POST https://heartwood-tooldef-convert.g7rgjskkw6.workers.dev/v1/convert \
  -H 'Content-Type: application/json' \
  -d '{"to":"anthropic","tools":[{"type":"function","function":{"name":"get_weather","description":"Get weather","parameters":{"type":"object","properties":{"city":{"type":"string"}},"required":["city"]}}}]}'
```

Accepted `from`/`to` values: `openai-chat`, `openai-responses`, `anthropic`,
`gemini`, `mcp`, `bedrock`. A gemini wrapper object (`{"functionDeclarations":
[...]}`) is accepted as `tools`. Bad input gets an honest 400 with the
supported-format list — never a guess.

## Tests

`node --test worker/tooldef-convert/test.mjs` — 14 offline tests, no network.

## Support

This tool is free and always will be. If it saves you time and you'd like to
support the open-source tools and the electricity bill behind them, an optional
USDC tip on Base mainnet to `0x009E0c38Ba4bB50Be3c8142C493d18e14fCE9EE6` is
gratefully received — entirely optional, never required.