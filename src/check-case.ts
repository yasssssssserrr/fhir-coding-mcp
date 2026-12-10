// check_case: the § 21 KHEntgG plausibility rules of kodier-check, run on one case against the BfArM 2026 catalogue.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { CATALOG_YEAR, makeLookup, type IcdCatalog, type Lookup, type OpsCatalog } from "./vendor/kodier-check/catalog.ts";
import { checkCase, ruleById } from "./vendor/kodier-check/rules.ts";
import type { Case } from "./vendor/kodier-check/sec21.ts";
import { ok, safely } from "./result.ts";

export const MAX_ITEMS = 100;

/** Reads icd10gm{year}.json and ops{year}.json as kodier-check's `npm run catalog` writes them. */
export function loadLookup(dir: string): Lookup {
  const read = (name: string) => JSON.parse(readFileSync(join(dir, name), "utf8"));
  const icd: IcdCatalog = read(`icd10gm${CATALOG_YEAR}.json`);
  const ops: OpsCatalog = read(`ops${CATALOG_YEAR}.json`);
  if (icd.system !== "icd" || ops.system !== "ops" || !Array.isArray(icd.codes) || !Array.isArray(ops.codes)) {
    throw new Error(`${dir}: not a kodier-check catalogue`);
  }
  if (icd.year !== CATALOG_YEAR || ops.year !== CATALOG_YEAR) throw new Error(`${dir}: catalogue year is not ${CATALOG_YEAR}`);
  return makeLookup(icd, ops);
}

const code = z.string().trim().min(1).max(20);
const side = z.enum(["", "R", "L", "B"]).default("");
const year = z.string().regex(/^\d{4}$/).default(CATALOG_YEAR);

export const caseInput = z.object({
  entgeltbereich: z.enum(["DRG", "PSY", "HYB", "PIA", "PEPP"]).default("DRG").describe("Entgeltbereich of the case"),
  sex: z.enum(["m", "w", "d", "x", "u"]).describe("Geschlecht as in the § 21 FALL file"),
  ageYears: z.number().int().min(0).max(130).optional(),
  ageDays: z.number().int().min(0).max(366).optional().describe("Only for patients under one year"),
  aufnahmegrund: z.string().regex(/^\d{4}$/).default("0101"),
  diagnoses: z
    .array(z.object({ art: z.enum(["HD", "ND"]), code, secondary: code.optional(), side, secondarySide: side, version: year }))
    .max(MAX_ITEMS),
  procedures: z.array(z.object({ code, side, version: year })).max(MAX_ITEMS).default([]),
});

export function toCase(input: z.output<typeof caseInput>): Case {
  return {
    key: "mcp",
    id: "mcp",
    line: 0,
    entgeltbereich: input.entgeltbereich,
    sex: input.sex,
    aufnahmegrund: input.aufnahmegrund,
    ageYears: input.ageYears,
    ageDays: input.ageDays,
    diagnoses: input.diagnoses.map((d, i) => ({ line: i + 1, art: d.art, version: d.version, code: d.code, side: d.side, secondary: d.secondary ?? "", secondarySide: d.secondarySide })),
    procedures: input.procedures.map((p, i) => ({ line: i + 1, version: p.version, code: p.code, side: p.side, date: "" })),
  };
}

export function runCheck(input: z.output<typeof caseInput>, lk: Lookup) {
  const findings = checkCase(toCase(input), lk).map((f) => {
    const rule = ruleById.get(f.rule);
    const item = f.file === "ICD" ? `diagnoses[${f.line! - 1}]` : f.file === "OPS" ? `procedures[${f.line! - 1}]` : "case";
    return { rule: f.rule, severity: f.severity, item, message: f.message, title: rule?.title ?? f.rule, source: rule?.source ?? "", heuristic: rule?.heuristic === true };
  });
  return { plausible: !findings.some((f) => f.severity === "Fehler"), catalogue: `ICD-10-GM ${CATALOG_YEAR}, OPS ${CATALOG_YEAR} (BfArM)`, rules: "kodier-check f9ef9f1", findings };
}

export function registerCheckCase(server: McpServer, lk: Lookup) {
  server.registerTool(
    "check_case",
    {
      title: "Check a hospital case (§ 21 KHEntgG)",
      description:
        `Runs the plausibility rules of kodier-check on one inpatient case: ICD-10-GM and OPS codes exist in the ${CATALOG_YEAR} catalogues, are terminal, ` +
        "star/exclamation codes are not primary, sex and age limits, OPS side and Entgeltbereich, exactly one main diagnosis. " +
        "Each finding cites its rule id and its source (BfArM metadata field or InEK specification). Not a grouper and not a billing check.",
      inputSchema: caseInput,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    safely(async (input) => ok(runCheck(input, lk))),
  );
}
