// Writes the full ICD-10-GM 2026 catalogue as a release folder for fhir-terminology-service, so that the evaluation does
// not run against a sample that holds exactly the expected codes.
//   KODIER_CHECK_DATA=<kodier-check>/public/data node eval/release.ts <folder>
// Then start the terminology service with TERMINOLOGY_RELEASE_DIR=<folder>. The content is BfArM's: keep it out of this repository.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Terminal (codable) codes only: a code that needs another digit must come back as not found. */
export function toClaml(codes: { code: string; title: string; terminal: boolean }[]): string {
  const classes = codes
    .filter((c) => c.terminal)
    .map((c) => `<Class code="${escape(c.code)}" kind="category"><Rubric kind="preferred"><Label xml:lang="de">${escape(c.title)}</Label></Rubric></Class>`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<ClaML version="2.0.0">\n${classes.join("\n")}\n</ClaML>\n`;
}

/** The value sets of all codes, which the search_codes tool reads. */
export const ALL_CODES = [
  { id: "icd-10-gm-all", url: "http://fhir.de/ValueSet/bfarm/icd-10-gm", system: "http://fhir.de/CodeSystem/bfarm/icd-10-gm" },
  { id: "loinc-all", url: "http://loinc.org/vs", system: "http://loinc.org" },
].map(({ system, ...v }) => ({ resourceType: "ValueSet", ...v, status: "active", compose: { include: [{ system }] } }));

if (import.meta.main) {
  const [target, data] = [process.argv[2], process.env.KODIER_CHECK_DATA];
  if (!target || !data) throw new Error("Usage: KODIER_CHECK_DATA=<kodier-check>/public/data node eval/release.ts <folder>");
  const { codes, year } = JSON.parse(readFileSync(join(data, "icd10gm2026.json"), "utf8"));
  const dir = join(target, "icd10gm");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `icd10gm${year}-terminal.xml`);
  writeFileSync(file, toClaml(codes));
  mkdirSync(join(target, "valuesets"), { recursive: true });
  for (const v of ALL_CODES) writeFileSync(join(target, "valuesets", `${v.id}.json`), JSON.stringify(v, null, 1));
  console.log(`${codes.filter((c: any) => c.terminal).length} codable codes written to ${file}`);
}
