// Vendored unchanged from kodier-check (MIT, Yasser Ibourk), src/csv.ts at commit f9ef9f1
// https://github.com/yasssssssserrr/kodier-check/blob/f9ef9f1/src/csv.ts
// CSV reading for the § 21 KHEntgG files: semicolon separated, header row, UTF-8 by specification.

// measured: 100k cases with a 55 MB ICD file take 1.7 s and ~550 MB heap in Chrome; see README "Limits"
export const MAX_FILE_BYTES = 100 * 1024 * 1024;

export interface Decoded {
  text: string;
  encoding: "UTF-8" | "Windows-1252";
}

/** Decodes bytes as UTF-8; falls back to Windows-1252 when the bytes are not valid UTF-8. */
export function decode(bytes: Uint8Array): Decoded {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return { text: text.replace(/^﻿/, ""), encoding: "UTF-8" };
  } catch {
    return { text: new TextDecoder("windows-1252").decode(bytes), encoding: "Windows-1252" };
  }
}

export interface Table {
  header: string[];
  rows: { line: number; values: string[] }[];
  problems: string[]; // per-row problems, e.g. wrong field count
}

/** Parses semicolon CSV with optional double-quote quoting ("" escapes a quote). */
export function parseCsv(text: string, file: string): Table {
  const records: { line: number; values: string[] }[] = [];
  let field = "";
  let values: string[] = [];
  let inQuotes = false;
  let line = 1;
  let recordLine = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        if (ch === "\n") line++;
        field += ch;
      }
    } else if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === ";") {
      values.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      values.push(field);
      if (!(values.length === 1 && values[0] === "")) records.push({ line: recordLine, values });
      values = [];
      field = "";
      line++;
      recordLine = line;
    } else {
      field += ch;
    }
  }
  if (inQuotes) throw new Error(`${file}: Anführungszeichen in Zeile ${recordLine} nicht geschlossen.`);
  values.push(field);
  if (!(values.length === 1 && values[0] === "")) records.push({ line: recordLine, values });

  const head = records.shift();
  if (!head) throw new Error(`${file}: Datei ist leer.`);
  const header = head.values.map((h) => h.trim());
  const problems: string[] = [];
  const rows = records.filter((r) => {
    if (r.values.length === header.length) return true;
    problems.push(`${file}, Zeile ${r.line}: ${r.values.length} statt ${header.length} Feldern, Zeile übersprungen.`);
    return false;
  });
  return { header, rows, problems };
}

/** German number: "1,88" or "1.234,5" -> number; empty -> undefined; junk -> NaN. */
export function parseGermanNumber(raw: string): number | undefined {
  const s = raw.trim();
  if (s === "") return undefined;
  if (!/^-?\d{1,3}(\.\d{3})*(,\d+)?$|^-?\d+(,\d+)?$/.test(s)) return NaN;
  return Number(s.replace(/\./g, "").replace(",", "."));
}
