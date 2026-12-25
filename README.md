# fhir-coding-mcp

[![CI](https://github.com/yasssssssserrr/fhir-coding-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/yasssssssserrr/fhir-coding-mcp/actions/workflows/ci.yml)

An MCP server that lets a language model check ICD-10-GM and LOINC codes against your own FHIR terminology server before it answers, and check a hospital case against the § 21 KHEntgG plausibility rules. Every answer names its source: the code system URL and version, the ConceptMap, or the rule id with its BfArM or InEK reference. A code the server does not know comes back as "not found", never as a guess.

It wraps two of my projects: [fhir-terminology-service](https://github.com/yasssssssserrr/fhir-terminology-service) (FHIR R4 `$lookup`, `$validate-code`, `$translate`, `$expand`) and the rules of [kodier-check](https://github.com/yasssssssserrr/kodier-check). An [evaluation](#evaluation) measures whether the tools cut invented or invalid codes. Other FHIR and terminology MCP servers, and what this one does not claim, are in [docs/RELATED.md](docs/RELATED.md).

**Stack:** TypeScript, [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) 2.5 (spec 2026-07-28), stdio transport, zod.

## Tools

All tools are read-only and return structured content with an output schema.

| Tool | Calls | Returns |
|---|---|---|
| `lookup_code` | `CodeSystem/$lookup` | `found`, display, `source` (code system URL and version) |
| `validate_code` | `CodeSystem/$validate-code`, or `ValueSet/$validate-code` with `valueSet` | `valid`, the correct display, the server's message, `source` |
| `search_codes` | `ValueSet/$expand` of all codes, once; then a word search in memory | `searchable`, the best matching codes with their display text, `source` |
| `translate_code` | `ConceptMap/$translate` (also `reverse`) | matches with equivalence, code, display, the ConceptMap URL and its comment (the UCUM unit for the lab mappings) |
| `expand_valueset` | `ValueSet/$expand` with `filter`, `count` (max 100), `offset` | `found`, total, concepts with system and version |
| `check_case` | kodier-check's rules, locally | `plausible`, findings with rule id, severity, the item they concern, title and source |

`check_case` takes one inpatient case (sex, age, Entgeltbereich, diagnoses with HD/ND, secondary code and side, procedures with side) and is offered only when `KODIER_CHECK_DATA` points at the ICD-10-GM 2026 and OPS 2026 catalogue (see Configuration). It is not a grouper and not a billing check.

What the model gets back in edge cases:

- **Code not in the server:** `found: false` (or `valid: false`) with the server's message and the cited code system and version. That is a normal result, not an error.
- **Code system the server does not serve** (SNOMED CT without a release, for example): `found: false`, `source: null` and a message saying the code cannot be checked here.
- **Server down, timed out, 5xx, a redirect, or not FHIR JSON:** an error result (`isError: true`) that says no code was checked and that the model must not answer with an unchecked code.
- **Invalid arguments** (a non-http system URL, codes with spaces or `&`, `count` over 100): rejected before any request.

The server only ever calls the configured terminology base URL: every request URL is built from it and checked to stay under it, and redirects are refused. `check_case` makes no network calls.

## Run

Needs Node.js 22.18 or later (tested on 26 only; the evaluation runs its TypeScript directly) and a running terminology server:

```powershell
git clone https://github.com/yasssssssserrr/fhir-terminology-service
cd fhir-terminology-service
docker compose up --build
```

Then build this server:

```powershell
git clone https://github.com/yasssssssserrr/fhir-coding-mcp
cd fhir-coding-mcp
npm ci
npm run build
```

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `FHIR_TX_URL` | `http://localhost:8080/fhir` | Base URL of the FHIR R4 terminology server; the only host the server contacts |
| `KODIER_CHECK_DATA` | unset (`check_case` off) | Folder with kodier-check's `icd10gm2026.json` and `ops2026.json`, for example `kodier-check/public/data` in a kodier-check checkout, or the files `npm run catalog` writes there from BfArM's downloads. Not included here |

### Claude Desktop

In `claude_desktop_config.json`:

```json
{
  "mcpServers": {
    "fhir-coding": {
      "command": "node",
      "args": ["C:/path/to/fhir-coding-mcp/dist/index.js"],
      "env": {
        "FHIR_TX_URL": "http://localhost:8080/fhir",
        "KODIER_CHECK_DATA": "C:/path/to/kodier-check/public/data"
      }
    }
  }
}
```

### Claude Code

```powershell
claude mcp add fhir-coding --env FHIR_TX_URL=http://localhost:8080/fhir -- node C:/path/to/fhir-coding-mcp/dist/index.js
```

## Evaluation

[`eval/cases.json`](eval/cases.json) holds 50 short German clinical snippets that I wrote for this; they contain no patient data. Each one has one expected code: 21 ICD-10-GM diagnoses and 29 LOINC laboratory tests, exactly the codes the terminology service ships as its sample. Snippets carry the detail that separates near neighbours: the CKD stage (N18.1 to N18.5), the specimen and fasting state of a glucose test (2339-0, 2345-7, 1558-6), the HbA1c method (4548-4, 17856-6), MDRD against CKD-EPI.

[`eval/run.ts`](eval/run.ts) asks a model for each snippet twice with the same prompt, once without tools and once with this server's tools, and requires a JSON answer `{system, code, display, source}`. Each answer falls into one category:

| Category | Meaning |
|---|---|
| exact | the expected code in the expected system (ICD-10-GM compared without dot and marks, so `U07.1!` counts) |
| other code system | a system URL other than the expected one, including other URLs for the same terminology; not counted as invalid |
| malformed | not a well-formed code: ICD-10-GM format or LOINC check digit |
| not codable | a well-formed ICD-10-GM code that is not a terminal code of the BfArM 2026 catalogue (invented, or too unspecific); needs `KODIER_CHECK_DATA` |
| another code the service holds | a real code, but the wrong one |
| not in the service | well-formed and not in the service. For ICD-10-GM with the catalogue this is a real code; for LOINC its existence cannot be checked without a LOINC release |
| no code | the model gave none |
| unfinished | the run ended without a final answer |

**Invalid** is malformed plus not codable. Keeping real codes that the service does not hold apart matters: without tools a model will often answer a real code outside the sample, and counting that as invented would inflate the no-tools error rate. The cited source counts as correct when it names the expected code system and, in the run with tools, the version the service reports for that code system (`sample`, or `user-supplied` for a loaded release); version is not scored without tools, where the model cannot know it.

### Load the full ICD-10-GM catalogue first

The sample holds exactly the 50 expected codes. Run against it, the tools reject every other real code, which favours the run with tools for a reason that has nothing to do with the model. For the diagnoses, give the service all 14,370 codable codes of ICD-10-GM 2026, generated from a kodier-check checkout:

```powershell
$env:KODIER_CHECK_DATA = "C:/path/to/kodier-check/public/data"
node eval/release.ts C:/path/to/releases
# then start fhir-terminology-service with TERMINOLOGY_RELEASE_DIR=C:/path/to/releases
```

The folder also gets the two value sets of all codes that `search_codes` reads (`http://fhir.de/ValueSet/bfarm/icd-10-gm` and `http://loinc.org/vs`); without them the tool answers `searchable: false`. Codes that need another digit are left out, so the service reports them as not found. LOINC stays on the sample unless you add your own `loinc/Loinc.csv`. The report names every code system for which the bias remains and gives the exact matches for diagnoses and laboratory tests separately.

### Run a local model

Any server with an OpenAI-compatible chat completions API works, for example Ollama. No API key, no cost, and the snippets stay on the machine:

```powershell
$env:OLLAMA_CONTEXT_LENGTH = "16384"; ollama serve           # the default of 4096 below 24 GB of VRAM can cut off tools and results
$env:EVAL_BASE_URL = "http://localhost:11434/v1"; $env:EVAL_MODEL = "<model>"; npm run eval
```

A URL on another machine needs `--yes`, and `EVAL_API_KEY` if the server asks for one. A run without a final answer (cut off at the token limit, longer than `EVAL_TIMEOUT_S` (600), or still calling tools after 8 turns) is reported apart from a model that gave no code. Reasoning models can use up the context before they answer; `EVAL_REASONING` (`none`, `low`, ...) sets their `reasoning_effort`, and the report names it.

### Compare with a search without a model

```powershell
$env:KODIER_CHECK_DATA = "C:/path/to/kodier-check/public/data"; node eval/word-search.ts
```

ranks the codable ICD-10-GM codes by how well their titles match the words of each diagnosis snippet (BM25). It finds the expected code first for 14 of 21 snippets and in the first ten for all 21, because the snippets often repeat the catalogue's wording. Read a model's result on them against that.

### Run an Anthropic model, or the mock

```powershell
$env:EVAL_MODEL = "mock"; npm run eval                       # scripted fake model: free, for CI
$env:EVAL_MODEL = "<model id>"; $env:ANTHROPIC_API_KEY = "<key>"; npm run eval -- --yes
```

A paid model is only called with `--yes`; without it the script prints the number of calls and a token estimate and stops. The API key goes to the model API only, not to the MCP server. Results are written to `eval/results/`.

**Results: not run yet with a real model.** CI runs the whole evaluation with a scripted mock model, whose numbers test the pipeline and say nothing about any model.

### Manual run in a chat app

Without an API key you can collect the answers by hand, for example in Claude Desktop with this server configured, and score them the same way:

```powershell
node eval/run.ts --print > prompts.md        # one message per snippet, instructions included
# paste each message into a new chat, once with the fhir-coding tools switched off and once with them on,
# and collect the replies in answers.json (format: eval/answers.example.json)
$env:EVAL_MODEL = "Claude Desktop, <model shown in the app>"; node eval/run.ts --score answers.json
```

Each entry is `{ "id", "withTools", "answer" }`, where `answer` is the reply as text (the JSON is taken out of it) or the JSON object. A reply without JSON counts as "no code". Missing snippets are allowed; the report says how many were scored. The report is headed as a manual run, because the app does not let you fix the model version or settings, may have other tools such as web search enabled, and does not record tool calls. Treat its numbers as an observation, not as a controlled result.

## Tests

```powershell
npm test                                                     # unit tests; integration tests are skipped
$env:FHIR_TX_URL = "http://localhost:8080/fhir"; npm run coverage   # with a running terminology service
```

Unit tests run every tool against a mocked FHIR server (found, not found, unserved code system, value sets, translations, paging, 422, 5xx, non-JSON, redirect, unreachable, input validation) and `check_case` on a seven-code synthetic catalogue. The integration tests start the built server over stdio against the real terminology service and run the evaluation with the mock model. CI checks out fhir-terminology-service at a pinned commit, starts it with Docker Compose, and runs both with coverage (threshold 80 % of lines; the vendored rule files are excluded, they are tested in kodier-check).

## Limits

- **Synthetic data only.** Not for clinical use, coding for billing, or any decision about a patient.
- **Samples, not catalogues.** Out of the box the terminology service knows 29 LOINC and 21 ICD-10-GM codes. With those, the model can confirm or reject a code; `search_codes` needs a value set of all codes, which the service does not ship. It matches whole words of the display text only, with no synonyms or word stems. Give the service a licensed release to check real codes.
- **`check_case` is only as good as kodier-check's rules**, which cite their sources and mark heuristics; see its [rule list](https://github.com/yasssssssserrr/kodier-check). They check one case at a time and do not group or price it.
- **No authentication**, stdio only. The terminology service has no authentication either; run both locally.
- The FHIR profile validator ([fhir-isik-mii-validator](https://github.com/yasssssssserrr/fhir-isik-mii-validator)) is not wrapped yet.

## License

[MIT](LICENSE) © Yasser Ibourk. [`src/vendor/kodier-check`](src/vendor/kodier-check) is copied unchanged from kodier-check (MIT, same author) at a pinned commit; see [NOTICE.md](NOTICE.md). No BfArM, LOINC or other terminology content is included.
