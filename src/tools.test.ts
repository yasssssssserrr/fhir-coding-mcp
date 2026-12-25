// The terminology tools against a mocked FHIR server (node:http), in process.
import { createServer as createHttpServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createServer } from "./server.ts";

const LOINC = "http://loinc.org";
const ICD = "http://fhir.de/CodeSystem/bfarm/icd-10-gm";
const VS = "https://example.org/fhir/ValueSet/ckd";
const outcome = (text: string) => ({ resourceType: "OperationOutcome", issue: [{ severity: "error", diagnostics: text }] });
const params = (...p: object[]) => ({ resourceType: "Parameters", parameter: p });
const bundle = (...resources: object[]) => ({ resourceType: "Bundle", entry: resources.map((resource) => ({ resource })) });

// "path?sorted query" -> [status, body] or a raw responder; anything else is a 404 OperationOutcome
const routes: Record<string, [number, unknown] | ((res: import("node:http").ServerResponse) => void)> = {
  [`/fhir/CodeSystem?url=${LOINC}`]: [200, bundle({ resourceType: "CodeSystem", url: LOINC, version: "sample" })],
  [`/fhir/CodeSystem?url=${ICD}`]: [200, bundle({ resourceType: "CodeSystem", url: ICD, version: "sample" })],
  [`/fhir/CodeSystem?url=http://snomed.info/sct`]: [200, bundle()],
  [`/fhir/CodeSystem/$lookup?code=4548-4&system=${LOINC}`]: [200, params({ name: "name", valueString: "LOINC" }, { name: "version", valueString: "sample" }, { name: "display", valueString: "Hemoglobin A1c/Hemoglobin.total in Blood" })],
  [`/fhir/CodeSystem/$lookup?code=9999-9&system=${LOINC}`]: [404, outcome(`Unable to find code '9999-9' in ${LOINC} (sample)`)],
  [`/fhir/CodeSystem/$validate-code?code=N18.3&display=falsch&url=${ICD}`]: [200, params({ name: "result", valueBoolean: false }, { name: "message", valueString: "Wrong display 'falsch'" }, { name: "display", valueString: "Chronische Nierenkrankheit, Stadium 3" })],
  [`/fhir/CodeSystem/$validate-code?code=N18.3&url=${ICD}`]: [200, params({ name: "result", valueBoolean: true }, { name: "display", valueString: "Chronische Nierenkrankheit, Stadium 3" })],
  [`/fhir/ValueSet/$validate-code?code=E78.0&system=${ICD}&url=${VS}`]: [200, params({ name: "result", valueBoolean: false }, { name: "message", valueString: "not in the value set" })],
  [`/fhir/ValueSet/$validate-code?code=E78.0&system=${ICD}&url=https://example.org/unknown`]: [404, outcome("Unknown value set https://example.org/unknown")],
  [`/fhir/ConceptMap/$translate?code=HBA1C&system=http://hospital.example.org/lis`]: [
    200,
    params(
      { name: "result", valueBoolean: true },
      {
        name: "match",
        part: [
          { name: "equivalence", valueCode: "equivalent" },
          { name: "concept", valueCoding: { system: LOINC, code: "4548-4", display: "HbA1c" } },
          { name: "source", valueUri: "https://example.org/ConceptMap/lab" },
          { name: "comment", valueString: "UCUM unit: %" },
        ],
      },
    ),
  ],
  [`/fhir/ConceptMap/$translate?code=X&system=${LOINC}`]: [200, params({ name: "result", valueBoolean: false }, { name: "match", part: [{ name: "equivalence", valueCode: "unmatched" }] })],
  [`/fhir/ConceptMap/$translate?code=1&reverse=true&system=${LOINC}`]: [200, params({ name: "result", valueBoolean: false }, { name: "message", valueString: "No mapping found" })],
  [`/fhir/ValueSet/$expand?count=2&filter=Stadium&offset=0&url=${VS}`]: [
    200,
    { resourceType: "ValueSet", url: VS, expansion: { total: 5, offset: 0, contains: [{ system: ICD, version: "sample", code: "N18.1", display: "Stadium 1" }] } },
  ],
  [`/fhir/ValueSet/$expand?count=20&offset=0&url=https://example.org/unknown`]: [404, outcome("Unknown value set")],
  [`/fhir/ValueSet/$expand?count=20&offset=0&url=https://example.org/huge`]: [422, outcome("Expansion too large")],
  // two pages of the value set of all ICD-10-GM codes
  [`/fhir/ValueSet/$expand?count=5000&offset=0&url=http://fhir.de/ValueSet/bfarm/icd-10-gm`]: [200, { resourceType: "ValueSet", expansion: { total: 2, contains: [{ code: "E78.0", display: "Reine Hypercholesterinämie" }] } }],
  [`/fhir/ValueSet/$expand?count=5000&offset=1&url=http://fhir.de/ValueSet/bfarm/icd-10-gm`]: [200, { resourceType: "ValueSet", expansion: { total: 2, contains: [{ code: "R80", display: "Isolierte Proteinurie" }] } }],
  [`/fhir/CodeSystem?url=https://example.org/broken`]: [500, outcome("boom")],
  [`/fhir/CodeSystem?url=https://example.org/html`]: (res) => res.writeHead(502, { "Content-Type": "text/html" }).end("<html>bad gateway</html>"),
  [`/fhir/CodeSystem?url=https://example.org/redirect`]: (res) => res.writeHead(302, { Location: "https://evil.example/" }).end(),
};

let http: Server;
let base: string;
const requests: string[] = [];

beforeAll(async () => {
  http = createHttpServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const sorted = [...url.searchParams].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join("&");
    const key = url.pathname + (sorted ? `?${sorted}` : "");
    requests.push(key);
    const route = routes[key];
    if (typeof route === "function") return route(res);
    const [status, body] = route ?? [404, outcome(`no route ${key}`)];
    res.writeHead(status, { "Content-Type": "application/fhir+json" }).end(JSON.stringify(body));
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}/fhir`;
});
afterAll(() => new Promise<void>((r) => http.close(() => r())));

async function client(txUrl = base) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ txUrl }).connect(a);
  const c = new Client({ name: "test", version: "0" });
  await c.connect(b);
  return c;
}

async function connect(txUrl = base) {
  const c = await client(txUrl);
  return async (name: string, args: Record<string, unknown>) => {
    const r: any = await c.callTool({ name, arguments: args });
    return { isError: r.isError === true, data: r.structuredContent, text: r.content[0].text as string };
  };
}

test("lists the five terminology tools as read-only, without check_case when no catalogue is set", async () => {
  const { tools } = await (await client()).listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(["expand_valueset", "lookup_code", "search_codes", "translate_code", "validate_code"]);
  expect(tools.every((t) => t.annotations?.readOnlyHint === true && t.outputSchema)).toBe(true);
});

test("lookup_code: a known code with its display and cited source", async () => {
  const call = await connect();
  const r = await call("lookup_code", { system: LOINC, code: "4548-4" });
  expect(r.isError).toBe(false);
  expect(r.data).toEqual({ found: true, system: LOINC, code: "4548-4", display: "Hemoglobin A1c/Hemoglobin.total in Blood", source: { codeSystem: LOINC, version: "sample" } });
  expect(JSON.parse(r.text)).toEqual(r.data);
});

test("lookup_code: an unknown code is 'not found', not an error and not a guess", async () => {
  const call = await connect();
  const r = await call("lookup_code", { system: LOINC, code: "9999-9" });
  expect(r.isError).toBe(false);
  expect(r.data.found).toBe(false);
  expect(r.data.display).toBeUndefined();
  expect(r.data.message).toContain("Unable to find code");
  expect(r.data.source).toEqual({ codeSystem: LOINC, version: "sample" });
});

test("lookup_code: a code system the server does not serve is told apart from an unknown code", async () => {
  const call = await connect();
  const r = await call("lookup_code", { system: "http://snomed.info/sct", code: "73211009" });
  expect(r.data).toMatchObject({ found: false, source: null });
  expect(r.data.message).toContain("does not serve");
});

test("validate_code: code system, wrong display, value set and unknown value set", async () => {
  const call = await connect();
  expect((await call("validate_code", { system: ICD, code: "N18.3" })).data).toMatchObject({ valid: true, display: "Chronische Nierenkrankheit, Stadium 3", source: { version: "sample" } });
  expect((await call("validate_code", { system: ICD, code: "N18.3", display: "falsch" })).data).toMatchObject({ valid: false, message: "Wrong display 'falsch'" });
  expect((await call("validate_code", { system: ICD, code: "E78.0", valueSet: VS })).data).toMatchObject({ valid: false, valueSet: VS, message: "not in the value set" });
  expect((await call("validate_code", { system: ICD, code: "E78.0", valueSet: "https://example.org/unknown" })).data).toMatchObject({ valid: false, message: "Unknown value set https://example.org/unknown" });
  expect((await call("validate_code", { system: "http://snomed.info/sct", code: "1" })).data).toMatchObject({ valid: false, source: null });
});

test("translate_code: matches name their ConceptMap; no match is result false", async () => {
  const call = await connect();
  const r = await call("translate_code", { system: "http://hospital.example.org/lis", code: "HBA1C" });
  expect(r.data).toEqual({
    result: true,
    matches: [{ equivalence: "equivalent", system: LOINC, code: "4548-4", display: "HbA1c", conceptMap: "https://example.org/ConceptMap/lab", comment: "UCUM unit: %" }],
  });
  const none = await call("translate_code", { system: LOINC, code: "1", reverse: true });
  expect(none.data).toEqual({ result: false, message: "No mapping found", matches: [] });
  const unmatched = await call("translate_code", { system: LOINC, code: "X" });
  expect(unmatched.isError).toBe(false);
  expect(unmatched.data.matches).toEqual([{ equivalence: "unmatched" }]);
});

test("expand_valueset: a page of concepts with versions; unknown is found false; 422 is an error result", async () => {
  const call = await connect();
  const r = await call("expand_valueset", { url: VS, filter: "Stadium", count: 2 });
  expect(r.data).toEqual({ found: true, valueSet: VS, total: 5, offset: 0, concepts: [{ system: ICD, version: "sample", code: "N18.1", display: "Stadium 1" }] });
  expect((await call("expand_valueset", { url: "https://example.org/unknown" })).data).toMatchObject({ found: false, concepts: [] });
  const huge = await call("expand_valueset", { url: "https://example.org/huge" });
  expect(huge.isError).toBe(true);
  expect(huge.text).toContain("Expansion too large");
});

test("input validation rejects bad arguments before any request is sent", async () => {
  const call = await connect();
  const before = requests.length;
  for (const args of [
    { system: "ftp://example.org", code: "1" },
    { system: "not a url", code: "1" },
    { system: LOINC, code: "" },
    { system: LOINC, code: "a b" },
    { system: LOINC, code: "x".repeat(41) },
    { system: LOINC, code: "1&url=http://evil" },
  ]) {
    expect((await call("lookup_code", args)).isError).toBe(true);
  }
  expect((await call("expand_valueset", { url: VS, count: 1000 })).isError).toBe(true);
  expect(requests.length).toBe(before);
});

test("backend failures are error results that tell the model not to answer with an unchecked code", async () => {
  const call = await connect();
  // "nobase": the search answers a 404 OperationOutcome, as a server does when FHIR_TX_URL misses the FHIR base path
  for (const system of ["https://example.org/broken", "https://example.org/html", "https://example.org/redirect", "https://example.org/nobase"]) {
    const r = await call("lookup_code", { system, code: "1" });
    expect(r.isError, system).toBe(true);
    expect(r.text).toContain("do not answer with an unchecked code");
  }
  expect(requests.some((r) => r.includes("evil"))).toBe(false);
});

test("an unreachable backend is an error result", async () => {
  const call = await connect("http://127.0.0.1:1/fhir");
  const r = await call("lookup_code", { system: LOINC, code: "4548-4" });
  expect(r.isError).toBe(true);
  expect(r.text).toContain("not reachable");
});

test("search_codes ranks by words over all pages; says so when a system cannot be searched", async () => {
  const call = await connect();
  expect(await call("search_codes", { system: ICD, text: "Proteinurie" })).toMatchObject({ isError: false, data: { searchable: true, concepts: [{ code: "R80", display: "Isolierte Proteinurie" }], source: { codeSystem: ICD } } });
  expect(await call("search_codes", { system: ICD, text: "Beinbruch" })).toMatchObject({ isError: false, data: { searchable: true, concepts: [], message: expect.stringContaining("other words") } });
  expect(await call("search_codes", { system: LOINC, text: "Glucose" })).toMatchObject({ isError: false, data: { searchable: false, concepts: [] } });
  expect(await call("search_codes", { system: "http://snomed.info/sct", text: "Diabetes" })).toMatchObject({ isError: false, data: { searchable: false, source: null } });
});
