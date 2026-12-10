// Vendored unchanged from kodier-check (MIT, Yasser Ibourk), src/catalog.ts at commit f9ef9f1
// https://github.com/yasssssssserrr/kodier-check/blob/f9ef9f1/src/catalog.ts
// BfArM metadata (TXT/CSV) -> compact catalogue used by the app.
// Field numbers refer to the BfArM readme files icd10gm2026syst_metadaten_liesmich.txt
// and ops2026syst_metadaten_liesmich.txt; see docs/RULES.md.

export const CATALOG_YEAR = "2026";

export interface IcdEntry {
  code: string; // Feld 7, e.g. "A00.0" (no dagger/star/exclamation mark)
  level: number; // Feld 1: 3, 4 or 5
  terminal: boolean; // Feld 2: T
  chapter: string; // Feld 4
  group: string; // Feld 5: first three-character code of the group
  title: string; // Feld 9, verbatim
  usage301: "P" | "O" | "Z" | "V"; // Feld 14
  sex?: "M" | "W"; // Feld 20
  sexError?: "K"; // Feld 21
  ageMin?: string; // Feld 22, e.g. "t028", "j012"
  ageMax?: string; // Feld 23
  ageError?: "M" | "K"; // Feld 24
  rare?: true; // Feld 25 = J
  noContent?: true; // Feld 26 = N
  ifsg?: true; // Feld 27 = J
  dagger?: true; // ClaML usage="dagger"
}

export interface OpsEntry {
  code: string; // Feld 7, e.g. "5-820.41"
  level: number; // Feld 1: 4, 5 or 6
  terminal: boolean; // Feld 2: T
  chapter: string; // Feld 4
  group: string; // Feld 5
  three: string; // Feld 6
  title: string; // Feld 9, verbatim
  side?: true; // Feld 8 = J (Seitenangabe erforderlich)
  validity: "0" | "1" | "2" | "3"; // Feld 13 (§ 17b / § 17d KHG)
  addOn?: true; // Feld 14 = J (Zusatzkode)
  once?: true; // Feld 15 = J (Einmalkode)
}

export interface Group {
  from: string;
  to: string;
  chapter: string;
  title: string;
}

export interface IcdCatalog {
  system: "icd";
  year: string;
  chapters: Record<string, string>;
  groups: Group[];
  codes: IcdEntry[];
}

export interface OpsCatalog {
  system: "ops";
  year: string;
  chapters: Record<string, string>;
  groups: Group[];
  threes: Record<string, string>; // three-character code -> title
  codes: OpsEntry[];
}

/** Key for ICD lookups: upper case, without dot, dash, dagger, star, exclamation mark or spaces. */
export function icdKey(raw: string): string {
  return raw.toUpperCase().replace(/[\s†+*!.\-]/g, "");
}

/** Key for OPS lookups: lower case, without dash, dot or spaces (§ 301 data may omit separators). */
export function opsKey(raw: string): string {
  return raw.toLowerCase().replace(/[\s.\-]/g, "");
}

// ICD-10-GM: letter, two digits, optionally dot and one or two characters; marks †, *, ! (or +) allowed.
const ICD_FORMAT = /^[A-Z]\d{2}(\.?[0-9A-Z]{1,2})?(\.-)?[†+*!]?$/;
// OPS: chapter digit, dash, three characters, optionally dot and one or two characters.
const OPS_FORMAT = /^[1-9]-?[0-9a-z]{3}(\.?[0-9a-z]{1,2})?$/;

export const isIcdFormat = (raw: string) => ICD_FORMAT.test(raw.trim().toUpperCase());
export const isOpsFormat = (raw: string) => OPS_FORMAT.test(raw.trim().toLowerCase());

const lines = (text: string) =>
  text
    .replace(/^﻿/, "")
    .split(/\r?\n/)
    .filter((l) => l.trim() !== "")
    .map((l) => l.split(";"));

function need(fields: string[], count: number, file: string): void {
  if (fields.length < count) {
    throw new Error(`${file}: Zeile mit ${fields.length} statt ${count} Feldern: ${fields.join(";").slice(0, 80)}`);
  }
}

function parseChapters(text: string, file: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of lines(text)) {
    need(f, 2, file);
    out[f[0]!] = f[1]!;
  }
  return out;
}

export interface IcdSources {
  kapitel: string;
  gruppen: string;
  kodes: string;
  daggers?: Set<string>; // codes marked usage="dagger" in the ClaML file
}

export function buildIcdCatalog(src: IcdSources): IcdCatalog {
  const groups = lines(src.gruppen).map((f) => {
    need(f, 4, "icd gruppen");
    return { from: f[0]!, to: f[1]!, chapter: f[2]!, title: f[3]! };
  });
  const codes = lines(src.kodes).map((f): IcdEntry => {
    need(f, 28, "icd kodes");
    const e: IcdEntry = {
      code: f[6]!,
      level: Number(f[0]),
      terminal: f[1] === "T",
      chapter: f[3]!,
      group: f[4]!,
      title: f[8]!,
      usage301: f[13] as IcdEntry["usage301"],
    };
    if (f[19] === "M" || f[19] === "W") e.sex = f[19];
    if (f[20] === "K") e.sexError = "K";
    if (f[21] !== "9999") e.ageMin = f[21]!;
    if (f[22] !== "9999") e.ageMax = f[22]!;
    if (f[23] === "M" || f[23] === "K") e.ageError = f[23];
    if (f[24] === "J") e.rare = true;
    if (f[25] === "N") e.noContent = true;
    if (f[26] === "J") e.ifsg = true;
    if (src.daggers?.has(e.code)) e.dagger = true;
    return e;
  });
  return { system: "icd", year: CATALOG_YEAR, chapters: parseChapters(src.kapitel, "icd kapitel"), groups, codes };
}

export interface OpsSources {
  kapitel: string;
  gruppen: string;
  dreisteller: string;
  kodes: string;
}

export function buildOpsCatalog(src: OpsSources): OpsCatalog {
  const groups = lines(src.gruppen).map((f) => {
    need(f, 4, "ops gruppen");
    return { chapter: f[0]!, from: f[1]!, to: f[2]!, title: f[3]! };
  });
  const threes: Record<string, string> = {};
  for (const f of lines(src.dreisteller)) {
    need(f, 4, "ops dreisteller");
    threes[f[2]!] = f[3]!;
  }
  const codes = lines(src.kodes).map((f): OpsEntry => {
    need(f, 15, "ops kodes");
    const e: OpsEntry = {
      code: f[6]!,
      level: Number(f[0]),
      terminal: f[1] === "T",
      chapter: f[3]!,
      group: f[4]!,
      three: f[5]!,
      title: f[8]!,
      validity: f[12] as OpsEntry["validity"],
    };
    if (f[7] === "J") e.side = true;
    if (f[13] === "J") e.addOn = true;
    if (f[14] === "J") e.once = true;
    return e;
  });
  return { system: "ops", year: CATALOG_YEAR, chapters: parseChapters(src.kapitel, "ops kapitel"), groups, threes, codes };
}

/** Codes marked as dagger codes in a ClaML file (attribute usage="dagger" on Class elements). */
export function claMLDaggers(xml: string): Set<string> {
  const out = new Set<string>();
  for (const m of xml.matchAll(/<Class\s[^>]*>/g)) {
    const tag = m[0];
    if (!/usage="dagger"/.test(tag)) continue;
    const code = /code="([^"]+)"/.exec(tag)?.[1];
    if (code) out.add(code);
  }
  return out;
}

export interface Lookup {
  icd: Map<string, IcdEntry>;
  ops: Map<string, OpsEntry>;
  icdCatalog: IcdCatalog;
  opsCatalog: OpsCatalog;
}

export function makeLookup(icdCatalog: IcdCatalog, opsCatalog: OpsCatalog): Lookup {
  return {
    icd: new Map(icdCatalog.codes.map((e) => [icdKey(e.code), e])),
    ops: new Map(opsCatalog.codes.map((e) => [opsKey(e.code), e])),
    icdCatalog,
    opsCatalog,
  };
}
