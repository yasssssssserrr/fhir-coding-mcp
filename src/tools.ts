// The five terminology tools. Each answer cites where it came from; a code the server does not know is "not found", never a guess.
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { ok, safely } from "./result.ts";
import { wordSearch, type Concept } from "./search.ts";
import { outcomeText, param, type TxClient } from "./tx.ts";

const canonical = z.url({ protocol: /^https?$/ }).max(300);
const system = canonical.describe("Code system URL, e.g. http://fhir.de/CodeSystem/bfarm/icd-10-gm or http://loinc.org");
const code = z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9][A-Za-z0-9.\-_:]*$/, "letters, digits and . - _ : only");
const display = z.string().trim().min(1).max(300);

const source = z.object({ codeSystem: z.string(), version: z.string().nullable() }).nullable();
const READ_ONLY = { readOnlyHint: true, openWorldHint: false } as const;
const NOT_SERVED = "This terminology server does not serve this code system, so the code cannot be checked here.";

/** The value set of all codes per code system: LOINC's own implicit value set, and the one of the German base profiles. */
const ALL_CODES: Record<string, string> = {
  "http://loinc.org": "http://loinc.org/vs",
  "http://fhir.de/CodeSystem/bfarm/icd-10-gm": "http://fhir.de/ValueSet/bfarm/icd-10-gm",
};
const PAGE = 5000;

export function registerTerminologyTools(server: McpServer, tx: TxClient) {
  const searches = new Map<string, (text: string) => Concept[]>();

  /** Search over all codes of a system, or null when the server has no value set of them. Loaded once per process. */
  async function searchOf(system: string) {
    const url = ALL_CODES[system];
    if (!url) return null;
    if (!searches.has(system)) {
      const concepts: Concept[] = [];
      for (;;) {
        const { status, body } = await tx.get("ValueSet/$expand", { url, count: PAGE, offset: concepts.length });
        if (status === 404) return null;
        const page = body?.expansion?.contains ?? [];
        for (const c of page) concepts.push({ code: c.code, display: c.display ?? "" });
        if (page.length === 0 || concepts.length >= (body.expansion.total ?? 0)) break;
      }
      searches.set(system, wordSearch(concepts));
    }
    return searches.get(system)!;
  }

  server.registerTool(
    "search_codes",
    {
      title: "Search codes by text",
      description:
        "Finds codes by words of their display text, best match first. Use it when you do not know the code for certain, then choose from the results. " +
        "ICD-10-GM texts are German; LOINC texts are English and name the substance, property and specimen, e.g. 'Glucose Mass/volume Blood'. Whole words only, no synonyms.",
      inputSchema: z.object({ system, text: z.string().trim().min(3).max(300), count: z.number().int().min(1).max(50).default(10) }),
      outputSchema: z.object({ searchable: z.boolean(), message: z.string().optional(), concepts: z.array(z.object({ code: z.string(), display: z.string() })), source }),
      annotations: READ_ONLY,
    },
    safely(async ({ system, text, count }) => {
      const src = await tx.codeSystem(system);
      if (!src) return ok({ searchable: false, message: NOT_SERVED, concepts: [], source: null });
      const search = await searchOf(system);
      if (!search) return ok({ searchable: false, message: "This server cannot search this code system; lookup_code can still check a code.", concepts: [], source: src });
      const concepts = search(text).slice(0, count);
      return ok({ searchable: true, ...(concepts.length ? {} : { message: "No display text shares a word with this text. Try other words." }), concepts, source: src });
    }),
  );

  server.registerTool(
    "lookup_code",
    {
      title: "Look up a code",
      description: "Display text of a code in ICD-10-GM, LOINC or another served code system (CodeSystem/$lookup). found=false means the code is not in the server's content.",
      inputSchema: z.object({ system, code }),
      outputSchema: z.object({ found: z.boolean(), system: z.string(), code: z.string(), display: z.string().optional(), message: z.string().optional(), source }),
      annotations: READ_ONLY,
    },
    safely(async ({ system, code }) => {
      const src = await tx.codeSystem(system);
      if (!src) return ok({ found: false, system, code, message: NOT_SERVED, source: null });
      const { status, body } = await tx.get("CodeSystem/$lookup", { system, code });
      if (status === 404) return ok({ found: false, system, code, message: outcomeText(body) ?? "not found", source: src });
      return ok({ found: true, system, code, display: param(body, "display"), source: { codeSystem: src.codeSystem, version: param(body, "version") ?? src.version } });
    }),
  );

  server.registerTool(
    "validate_code",
    {
      title: "Validate a code",
      description:
        "Is this code (and, if given, display) valid in the code system (CodeSystem/$validate-code), or in a value set when valueSet is given (ValueSet/$validate-code)? " +
        "valid=false with a message when it is not; the correct display is returned when the code exists.",
      inputSchema: z.object({ system, code, display: display.optional(), valueSet: canonical.optional().describe("Canonical URL of a value set") }),
      outputSchema: z.object({
        valid: z.boolean(),
        system: z.string(),
        code: z.string(),
        display: z.string().optional(),
        message: z.string().optional(),
        valueSet: z.string().optional(),
        source,
      }),
      annotations: READ_ONLY,
    },
    safely(async ({ system, code, display, valueSet }) => {
      const src = await tx.codeSystem(system);
      if (!src) return ok({ valid: false, system, code, valueSet, message: NOT_SERVED, source: null });
      const { status, body } = valueSet
        ? await tx.get("ValueSet/$validate-code", { url: valueSet, system, code, display })
        : await tx.get("CodeSystem/$validate-code", { url: system, code, display });
      if (status === 404) return ok({ valid: false, system, code, valueSet, message: outcomeText(body) ?? "not found", source: src });
      return ok({ valid: param(body, "result") === true, system, code, display: param(body, "display"), message: param(body, "message"), valueSet, source: src });
    }),
  );

  server.registerTool(
    "translate_code",
    {
      title: "Translate a code",
      description:
        "Maps a code with the server's ConceptMaps (ConceptMap/$translate), e.g. a local laboratory code of Klinikum Nord or Süd to LOINC. " +
        "With reverse=true the code is a target code and the matches are the source codes. Each match names its ConceptMap.",
      inputSchema: z.object({ system, code, targetSystem: canonical.optional(), reverse: z.boolean().default(false) }),
      outputSchema: z.object({
        result: z.boolean(),
        message: z.string().optional(),
        matches: z.array(
          z.object({ equivalence: z.string().optional(), system: z.string().optional(), code: z.string().optional(), display: z.string().optional(), conceptMap: z.string().optional(), comment: z.string().optional() }),
        ),
      }),
      annotations: READ_ONLY,
    },
    safely(async ({ system, code, targetSystem, reverse }) => {
      const { body } = await tx.get("ConceptMap/$translate", { system, code, targetsystem: targetSystem, reverse: reverse || undefined });
      const matches = (body?.parameter ?? [])
        .filter((p: any) => p.name === "match")
        .map((m: any) => {
          const part = (n: string) => m.part?.find((x: any) => x.name === n);
          const concept = part("concept")?.valueCoding ?? {};
          return { equivalence: part("equivalence")?.valueCode, system: concept.system, code: concept.code, display: concept.display, conceptMap: part("source")?.valueUri, comment: part("comment")?.valueString };
        });
      return ok({ result: param(body, "result") === true, message: param(body, "message") ?? outcomeText(body), matches });
    }),
  );

  server.registerTool(
    "expand_valueset",
    {
      title: "Expand a value set",
      description: "Lists the concepts of a value set (ValueSet/$expand), optionally filtered by text, in pages. found=false when the server does not know the value set.",
      inputSchema: z.object({
        url: canonical.describe("Canonical URL of the value set"),
        filter: z.string().trim().min(1).max(100).optional(),
        count: z.number().int().min(1).max(100).default(20),
        offset: z.number().int().min(0).max(100_000).default(0),
      }),
      outputSchema: z.object({
        found: z.boolean(),
        valueSet: z.string(),
        message: z.string().optional(),
        total: z.number().optional(),
        offset: z.number().optional(),
        concepts: z.array(z.object({ system: z.string(), version: z.string().optional(), code: z.string(), display: z.string().optional() })),
      }),
      annotations: READ_ONLY,
    },
    safely(async ({ url, filter, count, offset }) => {
      const { status, body } = await tx.get("ValueSet/$expand", { url, filter, count, offset });
      if (status === 404) return ok({ found: false, valueSet: url, message: outcomeText(body) ?? "not found", concepts: [] });
      const exp = body?.expansion ?? {};
      const concepts = (exp.contains ?? []).map((c: any) => ({ system: c.system, version: c.version, code: c.code, display: c.display }));
      return ok({ found: true, valueSet: body?.url ?? url, total: exp.total, offset: exp.offset ?? offset, concepts });
    }),
  );
}
