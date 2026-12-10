// Against a running fhir-terminology-service (sample data). Skipped unless FHIR_TX_URL is set; CI starts the service with Docker Compose.
import { Client } from "@modelcontextprotocol/client";
import { getDefaultEnvironment, StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { mockModel } from "../eval/mock-model.ts";
import { evaluate, loadCases } from "../eval/run.ts";

const TX = process.env.FHIR_TX_URL;
const ICD = "http://fhir.de/CodeSystem/bfarm/icd-10-gm";
const LOINC = "http://loinc.org";
const VS = "https://github.com/yasssssssserrr/fhir-terminology-service/fhir/ValueSet";

describe.skipIf(!TX)("against fhir-terminology-service", () => {
  const client = new Client({ name: "integration", version: "0" });
  const call = async (name: string, args: Record<string, unknown>) => {
    const r: any = await client.callTool({ name, arguments: args });
    expect(r.isError, r.content?.[0]?.text).not.toBe(true);
    return r.structuredContent;
  };

  beforeAll(() => client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], env: { ...getDefaultEnvironment(), FHIR_TX_URL: TX! }, stderr: "ignore" })));
  afterAll(() => client.close());

  test("lookup_code: known, unknown, unserved system", async () => {
    expect(await call("lookup_code", { system: ICD, code: "N18.3" })).toEqual({
      found: true,
      system: ICD,
      code: "N18.3",
      display: "Chronische Nierenkrankheit, Stadium 3",
      source: { codeSystem: ICD, version: "sample" },
    });
    expect(await call("lookup_code", { system: LOINC, code: "2339-1" })).toMatchObject({ found: false, source: { version: "sample" } });
    expect(await call("lookup_code", { system: "http://snomed.info/sct", code: "73211009" })).toMatchObject({ found: false, source: null });
  });

  test("validate_code: display check and value set membership", async () => {
    expect(await call("validate_code", { system: LOINC, code: "2339-0", display: "Glucose [Mass/volume] in Blood" })).toMatchObject({ valid: true });
    expect(await call("validate_code", { system: LOINC, code: "2339-0", display: "Glukose" })).toMatchObject({ valid: false, display: "Glucose [Mass/volume] in Blood" });
    expect(await call("validate_code", { system: LOINC, code: "4548-4", valueSet: `${VS}/lab-diabetes` })).toMatchObject({ valid: true });
    expect(await call("validate_code", { system: LOINC, code: "2160-0", valueSet: `${VS}/lab-diabetes` })).toMatchObject({ valid: false });
  });

  test("translate_code: local lab code to LOINC and back", async () => {
    const fwd = await call("translate_code", { system: "http://hospital.example.org/fhir/CodeSystem/nord/lis", code: "HBA1C" });
    expect(fwd.matches[0]).toMatchObject({ system: LOINC, code: "4548-4", conceptMap: expect.stringContaining("ConceptMap/local-lab-to-loinc") });
    const back = await call("translate_code", { system: LOINC, code: "4548-4", reverse: true });
    expect(back.matches.map((m: any) => m.code)).toContain("HBA1C");
  });

  test("the evaluation runs end to end with the scripted mock model", async () => {
    const { rows, markdown } = await evaluate(mockModel, loadCases(), TX!, process.env.KODIER_CHECK_DATA);
    const withTools = rows.filter((r) => r.withTools);
    const without = rows.filter((r) => !r.withTools);
    expect(rows).toHaveLength(100);
    // the mock invents a code for every fifth snippet; with tools it must never hand one on
    expect(without.filter((r) => r.category === "malformed" || r.category === "not-codable" || r.category === "outside-sample")).toHaveLength(10);
    expect(withTools.filter((r) => ["malformed", "not-codable", "outside-sample"].includes(r.category))).toHaveLength(0);
    expect(withTools.filter((r) => r.category === "exact").every((r) => r.sourceCorrect)).toBe(true);
    expect(markdown).toContain("| Exact match | 30 (60 %) | 30 (60 %) |");
  }, 120_000);

  test("expand_valueset: filter and paging", async () => {
    const r = await call("expand_valueset", { url: `${VS}/ckd-icd10gm`, filter: "Stadium 3", count: 5 });
    expect(r).toMatchObject({ found: true, total: 1, concepts: [{ system: ICD, version: "sample", code: "N18.3" }] });
    expect(await call("expand_valueset", { url: `${VS}/does-not-exist` })).toMatchObject({ found: false });
  });
});
