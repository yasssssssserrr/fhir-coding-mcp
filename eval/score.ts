// Scoring of one model answer. Separates malformed and nonexistent codes from real codes that are only outside the service's sample.
import { icdKey, isIcdFormat } from "../src/vendor/kodier-check/catalog.ts";

export const ICD = "http://fhir.de/CodeSystem/bfarm/icd-10-gm";
export const LOINC = "http://loinc.org";

export interface Answer {
  system?: string | null;
  /** Some models write a number here. */
  code?: string | number | null;
  display?: string | null;
  source?: { codeSystem?: string | null; version?: string | null } | null;
}

export type Category =
  | "exact" // the expected code
  | "abstained" // the model gave no code
  | "unfinished" // cut off, timed out or out of turns: says nothing about what the model would have answered
  | "wrong-system" // a system other than the expected one (another URL for the same terminology counts here too)
  | "malformed" // not a well-formed code of the system
  | "not-codable" // well-formed ICD-10-GM code that is not a terminal (codable) code of the 2026 catalogue: invented or too unspecific
  | "wrong-in-sample" // a real code the service holds, but not the expected one
  | "outside-sample"; // well-formed, not in the service; real for ICD-10-GM when the catalogue was given, unverifiable for LOINC

export interface Context {
  /** Does the terminology service hold this code? */
  inService(system: string, code: string): Promise<boolean>;
  /** icdKey()s of the terminal ICD-10-GM 2026 codes, when a catalogue is available. */
  icdCatalogue?: Set<string>;
  /** Version the service reports per code system URL: "sample", or "user-supplied" for a loaded release. */
  serviceVersions: Record<string, string>;
}

/** LOINC check digit: mod 10 over the digits before the dash (Luhn), as in the LOINC Users' Guide. */
export function loincWellFormed(code: string): boolean {
  const m = /^(\d{1,7})-(\d)$/.exec(code);
  if (!m) return false;
  let sum = 0;
  [...m[1]!].reverse().forEach((c, i) => {
    let d = Number(c);
    if (i % 2 === 0) d = d * 2 > 9 ? d * 2 - 9 : d * 2;
    sum += d;
  });
  return (10 - (sum % 10)) % 10 === Number(m[2]);
}

// ICD-10-GM: compare without dot and marks, so "U07.1!" and "J189" match U07.1 and J18.9
const norm = (system: string, code: string) => (system === ICD ? icdKey(code) : code.trim());

export async function categorise(a: Answer, expected: { system: string; code: string }, ctx: Context): Promise<Category> {
  const code = String(a.code ?? "").trim();
  if (!code || code.toLowerCase() === "null") return "abstained"; // some models write the word instead of JSON null
  const system = a.system ?? "";
  if (system !== expected.system) return "wrong-system";
  if (system === ICD ? !isIcdFormat(code) || code.endsWith("-") : !loincWellFormed(code)) return "malformed";
  if (norm(system, code) === norm(system, expected.code)) return "exact";
  // before asking the service: a full release may also hold codes that need another digit
  if (system === ICD && ctx.icdCatalogue && !ctx.icdCatalogue.has(icdKey(code))) return "not-codable";
  if (await ctx.inService(system, system === ICD ? code.trim().toUpperCase().replace(/[†+*!]$/, "") : code.trim())) return "wrong-in-sample";
  return "outside-sample";
}

/** Cited source names the expected code system and, when tools were available, the version the service reports. */
export function sourceCorrect(a: Answer, expectedSystem: string, withTools: boolean, serviceVersion: string): boolean {
  if (a.source?.codeSystem !== expectedSystem) return false;
  return !withTools || a.source.version === serviceVersion;
}
