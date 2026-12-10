// check_case on a synthetic seven-code catalogue (test/fixtures/catalogue; real code shapes, placeholder titles).
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { expect, test } from "vitest";
import { caseInput, loadLookup, runCheck } from "./check-case.ts";
import { createServer } from "./server.ts";

const FIXTURE = "test/fixtures/catalogue";
const lk = loadLookup(FIXTURE);
const check = (input: unknown) => runCheck(caseInput.parse(input), lk);
const rules = (input: unknown) => check(input).findings.map((f) => f.rule);

test("a plausible case has no findings", () => {
  const r = check({ sex: "w", ageYears: 30, diagnoses: [{ art: "HD", code: "O80" }], procedures: [{ code: "5-820.41", side: "L" }] });
  expect(r).toMatchObject({ plausible: true, findings: [], catalogue: "ICD-10-GM 2026, OPS 2026 (BfArM)", rules: "kodier-check f9ef9f1" });
});

test("findings cite rule id, title and source, and point at the item", () => {
  const r = check({ sex: "m", ageYears: 30, diagnoses: [{ art: "HD", code: "X99.9" }] });
  expect(r.plausible).toBe(false);
  expect(r.findings).toEqual([
    {
      rule: "ICD-UNBEKANNT",
      severity: "Fehler",
      item: "diagnoses[0]",
      message: "X99.9 gibt es in der ICD-10-GM 2026 nicht.",
      title: "ICD-Kode nicht in ICD-10-GM 2026",
      source: "BfArM, icd10gm2026syst_kodes.txt, Feld 7",
      heuristic: false,
    },
  ]);
});

test("the vendored rules fire: format, non-terminal, star code as primary, sex, OPS side, add-on only, no main diagnosis", () => {
  expect(rules({ sex: "m", diagnoses: [{ art: "HD", code: "N18.9" }, { art: "ND", code: "1234" }] })).toEqual(["ICD-FORMAT"]);
  expect(rules({ sex: "m", diagnoses: [{ art: "HD", code: "N18" }] })).toEqual(["ICD-NICHT-ENDSTELLIG"]);
  expect(rules({ sex: "m", diagnoses: [{ art: "HD", code: "G63.2" }] })).toEqual(["ICD-SEKUNDAER-ALS-PRIMAER"]);
  expect(rules({ sex: "m", diagnoses: [{ art: "HD", code: "E11.40", secondary: "G63.2" }] })).toEqual([]);
  expect(rules({ sex: "m", ageYears: 30, diagnoses: [{ art: "HD", code: "O80" }] })).toEqual(["ICD-GESCHLECHT"]);
  expect(rules({ sex: "w", ageYears: 30, diagnoses: [{ art: "HD", code: "O80" }], procedures: [{ code: "5-820.41" }] })).toEqual(["OPS-SEITE-FEHLT"]);
  expect(rules({ sex: "w", diagnoses: [{ art: "HD", code: "N18.9" }], procedures: [{ code: "5-984" }] })).toEqual(["OPS-ZUSATZKODE-ALLEIN"]);
  expect(rules({ sex: "w", diagnoses: [{ art: "ND", code: "N18.9" }] })).toEqual(["FALL-KEINE-HD"]);
  expect(rules({ sex: "w", diagnoses: [{ art: "HD", code: "N18.9", version: "2025" }] })).toEqual(["VER-ABWEICHEND"]);
});

test("input validation: unknown fields values and too many items are rejected", () => {
  expect(() => caseInput.parse({ sex: "q", diagnoses: [] })).toThrow();
  expect(() => caseInput.parse({ sex: "m", diagnoses: [{ art: "XX", code: "N18.9" }] })).toThrow();
  expect(() => caseInput.parse({ sex: "m", diagnoses: Array(101).fill({ art: "ND", code: "N18.9" }) })).toThrow();
  expect(() => caseInput.parse({ sex: "m", ageDays: 400, diagnoses: [] })).toThrow();
});

test("loadLookup refuses files that are not a kodier-check catalogue of the rules' year", () => {
  const dir = mkdtempSync(join(tmpdir(), "cat-"));
  writeFileSync(join(dir, "icd10gm2026.json"), JSON.stringify({ system: "icd", year: "2025", codes: [] }));
  writeFileSync(join(dir, "ops2026.json"), JSON.stringify({ system: "ops", year: "2026", codes: [] }));
  expect(() => loadLookup(dir)).toThrow("not 2026");
  writeFileSync(join(dir, "icd10gm2026.json"), JSON.stringify({ system: "ops", year: "2026", codes: [] }));
  expect(() => loadLookup(dir)).toThrow("not a kodier-check catalogue");
  expect(() => loadLookup(join(dir, "missing"))).toThrow();
});

test("check_case is offered over MCP when a catalogue folder is configured", async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ txUrl: "http://127.0.0.1:1/fhir", catalogueDir: FIXTURE }).connect(a);
  const client = new Client({ name: "test", version: "0" });
  await client.connect(b);
  expect((await client.listTools()).tools.map((t) => t.name)).toContain("check_case");
  const r: any = await client.callTool({ name: "check_case", arguments: { sex: "m", diagnoses: [{ art: "HD", code: "N18" }] } });
  expect(r.isError).not.toBe(true);
  expect(r.structuredContent.findings[0].rule).toBe("ICD-NICHT-ENDSTELLIG");
  const bad: any = await client.callTool({ name: "check_case", arguments: { sex: "m" } });
  expect(bad.isError).toBe(true);
});
