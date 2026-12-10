// Vendored unchanged from kodier-check (MIT, Yasser Ibourk), src/sec21.ts at commit f9ef9f1
// https://github.com/yasssssssserrr/kodier-check/blob/f9ef9f1/src/sec21.ts
// § 21 KHEntgG files FALL, ICD and OPS -> cases.
// Column names: InEK, Vereinbarung nach § 21 KHEntgG, Anlage, Fortschreibung vom 29.04.2026, Kapitel 3.
import { decode, MAX_FILE_BYTES, parseCsv, parseGermanNumber, type Table } from "./csv.ts";

const KEY_COLUMNS = ["IK", "Entlassender-Standort", "Entgeltbereich", "KH-internes-Kennzeichen"];
export const REQUIRED = {
  FALL: [...KEY_COLUMNS, "Geschlecht", "Aufnahmegrund", "Alter-in-Tagen-am-Aufnahmetag", "Alter-in-Jahren-am-Aufnahmetag"],
  ICD: [...KEY_COLUMNS, "Diagnoseart", "ICD-Version", "ICD-Kode", "Lokalisation", "Sekundär-Kode", "Lokalisation2"],
  OPS: [...KEY_COLUMNS, "OPS-Version", "OPS-Kode", "Lokalisation", "OPS-Datum"],
} as const;
export type FileKind = keyof typeof REQUIRED;

export interface Diagnosis {
  line: number;
  art: string; // HD | ND
  version: string;
  code: string;
  side: string;
  secondary: string;
  secondarySide: string;
}

export interface Procedure {
  line: number;
  version: string;
  code: string;
  side: string;
  date: string;
}

export interface Case {
  key: string; // IK|Standort|Entgeltbereich|Kennzeichen
  id: string; // KH-internes-Kennzeichen
  line: number;
  entgeltbereich: string;
  sex: string;
  aufnahmegrund: string;
  ageYears?: number;
  ageDays?: number;
  diagnoses: Diagnosis[];
  procedures: Procedure[];
}

export interface Orphan {
  file: "ICD" | "OPS";
  line: number;
  key: string;
  id: string;
}

export interface Dataset {
  cases: Case[];
  orphans: Orphan[];
  duplicates: { key: string; id: string; line: number }[];
  notices: string[]; // encoding and row problems
}

const keyOf = (get: (c: string) => string) => KEY_COLUMNS.map(get).join("|");

function accessor(table: Table, kind: FileKind) {
  const missing = REQUIRED[kind].filter((c) => !table.header.includes(c));
  if (missing.length) throw new Error(`${kind}: Spalte(n) fehlen: ${missing.join(", ")}`);
  const index = new Map(table.header.map((h, i) => [h, i]));
  return (values: string[]) => (col: string) => (values[index.get(col)!] ?? "").trim();
}

/** Builds cases from parsed tables. Joins on IK, Entlassender-Standort, Entgeltbereich and Kennzeichen. */
export function buildDataset(fall: Table, icd: Table, ops: Table): Dataset {
  const notices = [...fall.problems, ...icd.problems, ...ops.problems];
  const byKey = new Map<string, Case>();
  const duplicates: Dataset["duplicates"] = [];
  const getFall = accessor(fall, "FALL");
  for (const row of fall.rows) {
    const get = getFall(row.values);
    const key = keyOf(get);
    const id = get("KH-internes-Kennzeichen");
    if (byKey.has(key)) {
      duplicates.push({ key, id, line: row.line });
      continue;
    }
    const years = parseGermanNumber(get("Alter-in-Jahren-am-Aufnahmetag"));
    const days = parseGermanNumber(get("Alter-in-Tagen-am-Aufnahmetag"));
    if (Number.isNaN(years) || Number.isNaN(days)) notices.push(`FALL, Zeile ${row.line}: Altersangabe ist keine Zahl.`);
    byKey.set(key, {
      key,
      id,
      line: row.line,
      entgeltbereich: get("Entgeltbereich"),
      sex: get("Geschlecht").toLowerCase(),
      aufnahmegrund: get("Aufnahmegrund"),
      ageYears: Number.isNaN(years) ? undefined : years,
      ageDays: Number.isNaN(days) ? undefined : days,
      diagnoses: [],
      procedures: [],
    });
  }
  const orphans: Orphan[] = [];
  const getIcd = accessor(icd, "ICD");
  for (const row of icd.rows) {
    const get = getIcd(row.values);
    const c = byKey.get(keyOf(get));
    if (!c) {
      orphans.push({ file: "ICD", line: row.line, key: keyOf(get), id: get("KH-internes-Kennzeichen") });
      continue;
    }
    c.diagnoses.push({
      line: row.line,
      art: get("Diagnoseart").toUpperCase(),
      version: get("ICD-Version"),
      code: get("ICD-Kode"),
      side: get("Lokalisation"),
      secondary: get("Sekundär-Kode"),
      secondarySide: get("Lokalisation2"),
    });
  }
  const getOps = accessor(ops, "OPS");
  for (const row of ops.rows) {
    const get = getOps(row.values);
    const c = byKey.get(keyOf(get));
    if (!c) {
      orphans.push({ file: "OPS", line: row.line, key: keyOf(get), id: get("KH-internes-Kennzeichen") });
      continue;
    }
    c.procedures.push({
      line: row.line,
      version: get("OPS-Version"),
      code: get("OPS-Kode"),
      side: get("Lokalisation"),
      date: get("OPS-Datum"),
    });
  }
  return { cases: [...byKey.values()], orphans, duplicates, notices };
}

/** Reads the three files (bytes), checking size and encoding. */
export function readDataset(files: Record<FileKind, { name: string; bytes: Uint8Array }>): Dataset {
  const notices: string[] = [];
  const table = (kind: FileKind) => {
    const f = files[kind];
    if (f.bytes.byteLength > MAX_FILE_BYTES) {
      throw new Error(`${f.name}: größer als ${MAX_FILE_BYTES / 1024 / 1024} MB, bitte aufteilen.`);
    }
    const { text, encoding } = decode(f.bytes);
    if (encoding !== "UTF-8") notices.push(`${f.name}: nicht UTF-8 (laut InEK vorgeschrieben), als ${encoding} gelesen.`);
    return parseCsv(text, f.name);
  };
  const ds = buildDataset(table("FALL"), table("ICD"), table("OPS"));
  return { ...ds, notices: [...notices, ...ds.notices] };
}

/** Guesses FALL/ICD/OPS from a file name such as "FALL.csv" or "ICD_2026.csv". */
export function kindFromName(name: string): FileKind | undefined {
  const n = name.toUpperCase();
  if (n.startsWith("FALL")) return "FALL";
  if (n.startsWith("ICD")) return "ICD";
  if (n.startsWith("OPS")) return "OPS";
  return undefined;
}
