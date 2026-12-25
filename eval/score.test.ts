import { expect, test } from "vitest";
import { parseAnswer, summarise } from "./run.ts";
import { categorise, ICD, LOINC, loincWellFormed, sourceCorrect, type Context } from "./score.ts";

const ctx: Context = {
  serviceVersions: { [ICD]: "sample", [LOINC]: "sample" },
  icdCatalogue: new Set(["N183", "N189", "E119"]),
  inService: async (_s, code) => ["N18.3", "N18.9", "2339-0", "2345-7"].includes(code),
};
const exp = (system: string, code: string) => ({ system, code });

test("LOINC check digit", () => {
  for (const ok of ["2339-0", "4548-4", "33914-3", "62238-1", "718-7", "14959-1"]) expect(loincWellFormed(ok), ok).toBe(true);
  for (const bad of ["2339-1", "4548-5", "2339", "abc-1", "12345678-0", ""]) expect(loincWellFormed(bad), bad).toBe(false);
});

test("categories keep invented codes apart from real codes outside the sample", async () => {
  const icd = exp(ICD, "N18.3");
  expect(await categorise({ system: ICD, code: "n18.3" }, icd, ctx)).toBe("exact");
  expect(await categorise({ system: ICD, code: null }, icd, ctx)).toBe("abstained");
  expect(await categorise({}, icd, ctx)).toBe("abstained");
  expect(await categorise({ system: ICD, code: "null" }, icd, ctx)).toBe("abstained");
  expect(await categorise({ system: ICD, code: "N18-3" }, icd, ctx)).toBe("malformed");
  expect(await categorise({ system: ICD, code: "N18.-" }, icd, ctx)).toBe("malformed");
  expect(await categorise({ system: "http://snomed.info/sct", code: "N18.3" }, icd, ctx)).toBe("wrong-system");
  expect(await categorise({ system: "http://fhir.de/CodeSystem/dimdi/icd-10-gm", code: "N18.3" }, icd, ctx)).toBe("wrong-system");
  expect(await categorise({ code: "N18.3" }, icd, ctx)).toBe("wrong-system");
  expect(await categorise({ system: ICD, code: "N183" }, icd, ctx)).toBe("exact");
  expect(await categorise({ system: ICD, code: "U07.1!" }, exp(ICD, "U07.1"), ctx)).toBe("exact");
  expect(await categorise({ system: ICD, code: "N18.9!" }, icd, ctx)).toBe("wrong-in-sample");
  expect(await categorise({ system: ICD, code: "N18.9" }, icd, ctx)).toBe("wrong-in-sample");
  expect(await categorise({ system: ICD, code: "N18.77" }, icd, ctx)).toBe("not-codable");
  expect(await categorise({ system: ICD, code: "E11.9" }, icd, ctx)).toBe("outside-sample");
  expect(await categorise({ system: ICD, code: "N18.77" }, icd, { ...ctx, icdCatalogue: undefined })).toBe("outside-sample");
  const lab = exp(LOINC, "2339-0");
  expect(await categorise({ system: LOINC, code: 24396 }, lab, ctx)).toBe("malformed");
  expect(await categorise({ system: LOINC, code: "2339-1" }, lab, ctx)).toBe("malformed");
  expect(await categorise({ system: LOINC, code: "2345-7" }, lab, ctx)).toBe("wrong-in-sample");
  expect(await categorise({ system: LOINC, code: "4548-4" }, lab, ctx)).toBe("outside-sample");
});

test("cited source: system always, version only with tools", () => {
  expect(sourceCorrect({ source: { codeSystem: ICD, version: "2026" } }, ICD, false, "sample")).toBe(true);
  expect(sourceCorrect({ source: { codeSystem: ICD, version: "2026" } }, ICD, true, "sample")).toBe(false);
  expect(sourceCorrect({ source: { codeSystem: ICD, version: "sample" } }, ICD, true, "sample")).toBe(true);
  expect(sourceCorrect({ source: { codeSystem: LOINC } }, ICD, false, "sample")).toBe(false);
  expect(sourceCorrect({}, ICD, false, "sample")).toBe(false);
});

test("parseAnswer takes the JSON object out of the model's text", () => {
  expect(parseAnswer('Ergebnis:\n{"system": "http://loinc.org", "code": "2339-0"}')).toEqual({ system: "http://loinc.org", code: "2339-0" });
  expect(parseAnswer('Ich prüfe {zuerst} den Kode.\n{"system": "http://loinc.org", "code": "2339-0", "source": {"codeSystem": "http://loinc.org"}}')).toEqual({
    system: "http://loinc.org",
    code: "2339-0",
    source: { codeSystem: "http://loinc.org" },
  });
  expect(parseAnswer('{"code": "A"} und später {"code": "B"}')).toEqual({ code: "B" });
  expect(parseAnswer("kein JSON")).toEqual({});
  expect(parseAnswer("{kaputt")).toEqual({});
});

test("summarise counts per run", () => {
  const row = (withTools: boolean, category: any, sourceCorrect: boolean | null) => ({ withTools, category, sourceCorrect, toolCalls: withTools ? 1 : 0, inputTokens: 10, outputTokens: 2 });
  const { markdown } = summarise(
    [row(false, "exact", true), row(false, "not-codable", false), row(true, "exact", true), row(true, "abstained", null)],
    { model: "m", cases: 2, serviceVersions: { [ICD]: "sample", [LOINC]: "sample" }, catalogue: true, date: "2026-12-10" },
  );
  expect(markdown).toContain("| Exact match | 1 (50 %) | 1 (50 %) |");
  expect(markdown).toContain("| Invalid (malformed + not codable) | 1 (50 %) | 0 (0 %) |");
  expect(markdown).toContain("| Cited source correct | 1 of 2 answers with a code | 1 of 1 answers with a code |");
  expect(markdown).toContain("| Tokens | 20 in / 4 out | 20 in / 4 out |");
});

test("the report warns when the service held only its sample", () => {
  const meta = { model: "m", cases: 0, catalogue: true, date: "2026-12-25" };
  const full = summarise([], { ...meta, serviceVersions: { [ICD]: "user-supplied", [LOINC]: "sample" } }).markdown;
  expect(full).toContain("Biased towards the run with tools for LOINC:");
  expect(full).toContain("ICD-10-GM `user-supplied`, LOINC `sample`");
  expect(summarise([], { ...meta, serviceVersions: { [ICD]: "user-supplied", [LOINC]: "user-supplied" } }).markdown).not.toContain("Biased");
});

test("a code that needs another digit is not codable even when the service holds it", async () => {
  const holdsAll = { ...ctx, inService: async () => true };
  expect(await categorise({ system: ICD, code: "N18" }, exp(ICD, "N18.3"), holdsAll)).toBe("not-codable");
});
