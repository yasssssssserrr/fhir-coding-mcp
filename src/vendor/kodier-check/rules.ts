// Vendored unchanged from kodier-check (MIT, Yasser Ibourk), src/rules.ts at commit f9ef9f1
// https://github.com/yasssssssserrr/kodier-check/blob/f9ef9f1/src/rules.ts
// Plausibility rules. Every rule cites its source; rules without an official source are marked heuristic.
// Full list with file and column references: docs/RULES.md.
import { CATALOG_YEAR, icdKey, isIcdFormat, isOpsFormat, opsKey, type IcdEntry, type Lookup } from "./catalog.ts";
import type { Case, Dataset, Diagnosis } from "./sec21.ts";

export type Severity = "Fehler" | "Warnung" | "Hinweis";

export interface Rule {
  id: string;
  title: string;
  source: string;
  heuristic?: true;
}

const ICD_META = "BfArM, icd10gm2026syst_kodes.txt";
const OPS_META = "BfArM, ops2026syst_kodes.txt";
const INEK = "InEK, Vereinbarung nach § 21 KHEntgG, Anlage (Fortschreibung 29.04.2026)";

export const RULES: Rule[] = [
  { id: "DAT-DOPPELT", title: "Fall mehrfach in FALL", source: `${INEK}, Datei Fall: KH-internes Kennzeichen ist Primärschlüssel` },
  { id: "DAT-OHNE-FALL", title: "ICD/OPS-Zeile ohne Fall", source: `${INEK}, Datei ICD/OPS: Zuordnung über IK, Standort, Entgeltbereich, Kennzeichen` },
  { id: "FALL-KEINE-DIAGNOSE", title: "Fall ohne Diagnose", source: `${INEK}, Datei ICD, Diagnoseart: „mindestens eine Diagnose“` },
  { id: "FALL-KEINE-HD", title: "Keine Hauptdiagnose", source: `${INEK}, Datei ICD, Diagnoseart (HD) für DRG, HYB, PSY; nicht bei Aufnahmegrund 04xx` },
  { id: "FALL-MEHRERE-HD", title: "Mehrere verschiedene Hauptdiagnosen", source: "Heuristik: nur eine Hauptdiagnose je Fall (DKR D002, Wortlaut nicht geprüft)", heuristic: true },
  { id: "FALL-HD-NICHT-ERSTE", title: "Hauptdiagnose nicht zuerst", source: `${INEK}, ICD-Kode: „Als erste Diagnose soll die Hauptdiagnose … übermittelt werden“` },
  { id: "VER-ABWEICHEND", title: "Andere Katalogversion", source: `${INEK}, ICD-Version / OPS-Version (4-stellige Jahreszahl)` },
  { id: "ICD-FORMAT", title: "ICD-Kode formal ungültig", source: `${INEK}, ICD-Kode „mit Sonderzeichen“; ${ICD_META}, Feld 6–8` },
  { id: "ICD-UNBEKANNT", title: "ICD-Kode nicht in ICD-10-GM 2026", source: `${ICD_META}, Feld 7` },
  { id: "ICD-NICHT-ENDSTELLIG", title: "ICD-Kode nicht endstellig", source: `${ICD_META}, Feld 2 (N = kein kodierbarer Endpunkt)` },
  { id: "ICD-SEKUNDAER-ALS-PRIMAER", title: "Stern-/Ausrufezeichenkode im Primärfeld", source: `${ICD_META}, Feld 14 (O/Z = nur als Stern-/Ausrufezeichenschlüsselnummer); ${INEK}, Sekundär-Kode` },
  { id: "ICD-GESCHLECHT", title: "Geschlechtsbezug verletzt", source: `${ICD_META}, Feld 20–21 (Kann-Fehler)` },
  { id: "ICD-ALTER", title: "Altersbezug verletzt", source: `${ICD_META}, Feld 22–24 (Muss-/Kann-Fehler)` },
  { id: "ICD-SELTEN", title: "In Mitteleuropa sehr seltene Krankheit", source: `${ICD_META}, Feld 25 (Kann-Fehler)` },
  { id: "ICD-OHNE-INHALT", title: "Schlüsselnummer ohne Inhalt", source: `${ICD_META}, Feld 26 (Kann-Fehler)` },
  { id: "OPS-FORMAT", title: "OPS-Kode formal ungültig", source: `${INEK}, OPS-Kode; ${OPS_META}, Feld 7` },
  { id: "OPS-UNBEKANNT", title: "OPS-Kode nicht in OPS 2026", source: `${OPS_META}, Feld 7` },
  { id: "OPS-NICHT-ENDSTELLIG", title: "OPS-Kode nicht endstellig", source: `${OPS_META}, Feld 2 (N = kein kodierbarer Endpunkt)` },
  { id: "OPS-SEITE-FEHLT", title: "Seitenangabe fehlt", source: `${OPS_META}, Feld 8 (Seitenangabe erforderlich); ${INEK}, Lokalisation` },
  { id: "LOK-WERT", title: "Lokalisation ungültig", source: `${INEK}, Lokalisation (R, L, B)` },
  { id: "OPS-ENTGELTSYSTEM", title: "OPS-Kode im Entgeltsystem nicht gültig", source: `${OPS_META}, Feld 13 (§ 17b / § 17d KHG)` },
  { id: "OPS-ZUSATZKODE-ALLEIN", title: "Nur Zusatzkodes ohne Primärkode", source: `${OPS_META}, Feld 14 (Zusatzkode)` },
  { id: "OPS-EINMALKODE-MEHRFACH", title: "Einmalkode mehrfach", source: `${OPS_META}, Feld 15 (Einmalkode)` },
];

export const ruleById = new Map(RULES.map((r) => [r.id, r]));

export interface Finding {
  rule: string;
  severity: Severity;
  caseId: string;
  caseKey: string;
  message: string;
  file?: "FALL" | "ICD" | "OPS";
  line?: number;
}

type Emit = (rule: string, severity: Severity, message: string, file?: Finding["file"], line?: number) => void;

const KHENTGG = new Set(["DRG", "HYB", "PSY"]);

/** Age limit "t028" / "j012" -> { unit, n }. */
function parseAge(limit: string) {
  return { unit: limit[0] as "t" | "j", n: Number(limit.slice(1)) };
}

// Only flags an age violation that holds under both readings of InEK's day count
// (day of birth = "1") and BfArM's "vollendete Lebenstage"; see docs/RULES.md.
export function ageViolation(e: IcdEntry, years?: number, days?: number): string | undefined {
  if (e.ageMin) {
    const { unit, n } = parseAge(e.ageMin);
    if (unit === "j" && years !== undefined && years < n) return `unter ${n} Jahren nicht plausibel (Patient: ${years} J.)`;
    if (unit === "t" && days !== undefined && days < n) return `unter ${n} Lebenstagen nicht plausibel (Patient: ${days} T.)`;
  }
  if (e.ageMax) {
    const { unit, n } = parseAge(e.ageMax);
    if (unit === "j" && years !== undefined && years > n) return `über ${n} Jahren nicht plausibel (Patient: ${years} J.)`;
    if (unit === "t") {
      if (days !== undefined && days - 1 > n) return `über ${n} Lebenstagen nicht plausibel (Patient: ${days} T.)`;
      if (days === undefined && years !== undefined && years >= 1) return `über ${n} Lebenstagen nicht plausibel (Patient: ${years} J.)`;
    }
  }
  return undefined;
}

function checkIcdCode(raw: string, role: "primary" | "secondary", d: Diagnosis, c: Case, lk: Lookup, emit: Emit) {
  if (!isIcdFormat(raw)) return emit("ICD-FORMAT", "Fehler", `„${raw}“ ist kein ICD-10-GM-Kode.`, "ICD", d.line);
  const e = lk.icd.get(icdKey(raw.replace(/\.-$/, "")));
  if (!e) return emit("ICD-UNBEKANNT", "Fehler", `${raw} gibt es in der ICD-10-GM ${CATALOG_YEAR} nicht.`, "ICD", d.line);
  // In 2026, Feld 14 "V" (not allowed) and Feld 2 "N" (not terminal) mark exactly the same codes.
  if (!e.terminal) return emit("ICD-NICHT-ENDSTELLIG", "Fehler", `${e.code} ist nicht endstellig, bitte spezifischer kodieren.`, "ICD", d.line);
  if (role === "primary" && (e.usage301 === "O" || e.usage301 === "Z")) {
    const kind = e.usage301 === "O" ? "Sternkode" : "Ausrufezeichenkode";
    emit(
      "ICD-SEKUNDAER-ALS-PRIMAER",
      d.art === "HD" ? "Fehler" : "Warnung",
      `${e.code} ist nur als ${kind} zugelassen und gehört in das Feld Sekundär-Kode${d.art === "HD" ? ", nicht als Hauptdiagnose" : ""}.`,
      "ICD",
      d.line,
    );
  }
  if (e.sex && (c.sex === "m" || c.sex === "w") && c.sex !== e.sex.toLowerCase()) {
    emit("ICD-GESCHLECHT", "Warnung", `${e.code} ist ${e.sex === "M" ? "männlich" : "weiblich"} bezogen, Fall: ${c.sex}.`, "ICD", d.line);
  }
  if (e.ageError) {
    const v = ageViolation(e, c.ageYears, c.ageDays);
    if (v) emit("ICD-ALTER", e.ageError === "M" ? "Fehler" : "Warnung", `${e.code}: ${v}.`, "ICD", d.line);
  }
  if (e.rare) emit("ICD-SELTEN", "Warnung", `${e.code} ist in Mitteleuropa sehr selten, bitte prüfen.`, "ICD", d.line);
  if (e.noContent) emit("ICD-OHNE-INHALT", "Warnung", `${e.code} ist eine Schlüsselnummer ohne Inhalt.`, "ICD", d.line);
}

function checkSide(side: string, file: "ICD" | "OPS", line: number, emit: Emit) {
  if (side !== "" && !["R", "L", "B"].includes(side.toUpperCase())) {
    emit("LOK-WERT", "Fehler", `Lokalisation „${side}“ ist nicht R, L oder B.`, file, line);
  }
}

function checkDiagnoses(c: Case, lk: Lookup, emit: Emit) {
  if (c.diagnoses.length === 0) return emit("FALL-KEINE-DIAGNOSE", "Fehler", "Für den Fall ist keine Diagnose übermittelt.", "FALL", c.line);
  const hds = c.diagnoses.filter((d) => d.art === "HD");
  const preOnly = c.aufnahmegrund.startsWith("04");
  if (hds.length === 0 && KHENTGG.has(c.entgeltbereich) && !preOnly) {
    emit("FALL-KEINE-HD", "Fehler", "Keine Diagnose mit Diagnoseart HD.", "FALL", c.line);
  }
  const distinctHd = new Set(hds.map((d) => icdKey(d.code)));
  if (distinctHd.size > 1) emit("FALL-MEHRERE-HD", "Warnung", `${distinctHd.size} verschiedene Hauptdiagnosen.`, "ICD", hds[1]!.line);
  if (hds.length > 0 && c.diagnoses[0]!.art !== "HD") emit("FALL-HD-NICHT-ERSTE", "Hinweis", "Die Hauptdiagnose steht nicht an erster Stelle.", "ICD", hds[0]!.line);
  for (const d of c.diagnoses) {
    if (d.version !== CATALOG_YEAR) {
      emit("VER-ABWEICHEND", "Warnung", `ICD-Version ${d.version || "leer"}, geprüft wird gegen ${CATALOG_YEAR}; Kode nicht geprüft.`, "ICD", d.line);
      continue;
    }
    checkIcdCode(d.code, "primary", d, c, lk, emit);
    if (d.secondary) checkIcdCode(d.secondary, "secondary", d, c, lk, emit);
    checkSide(d.side, "ICD", d.line, emit);
    checkSide(d.secondarySide, "ICD", d.line, emit);
  }
}

function checkProcedures(c: Case, lk: Lookup, emit: Emit) {
  const seen = new Map<string, number>();
  let primaryCount = 0;
  const addOns: string[] = [];
  for (const p of c.procedures) {
    if (p.version !== CATALOG_YEAR) {
      emit("VER-ABWEICHEND", "Warnung", `OPS-Version ${p.version || "leer"}, geprüft wird gegen ${CATALOG_YEAR}; Kode nicht geprüft.`, "OPS", p.line);
      continue;
    }
    checkSide(p.side, "OPS", p.line, emit);
    if (!isOpsFormat(p.code)) {
      emit("OPS-FORMAT", "Fehler", `„${p.code}“ ist kein OPS-Kode.`, "OPS", p.line);
      continue;
    }
    const e = lk.ops.get(opsKey(p.code));
    if (!e) {
      emit("OPS-UNBEKANNT", "Fehler", `${p.code} gibt es im OPS ${CATALOG_YEAR} nicht.`, "OPS", p.line);
      continue;
    }
    if (!e.terminal) {
      emit("OPS-NICHT-ENDSTELLIG", "Fehler", `${e.code} ist nicht endstellig.`, "OPS", p.line);
      continue;
    }
    if (e.side && p.side === "") emit("OPS-SEITE-FEHLT", "Fehler", `${e.code} verlangt eine Seitenangabe (R, L oder B).`, "OPS", p.line);
    const invalid =
      (c.entgeltbereich === "DRG" && (e.validity === "1" || e.validity === "3")) ||
      (c.entgeltbereich === "PSY" && (e.validity === "0" || e.validity === "3"));
    if (invalid) {
      // only "3 in DRG" is stated verbatim in the BfArM readme; the other cases are inferred from the list of values
      const verbatim = c.entgeltbereich === "DRG" && e.validity === "3";
      emit("OPS-ENTGELTSYSTEM", verbatim ? "Fehler" : "Warnung", `${e.code} ist im Entgeltbereich ${c.entgeltbereich} nicht gültig (Kennzeichen ${e.validity}).`, "OPS", p.line);
    }
    if (e.addOn) addOns.push(e.code);
    else primaryCount++;
    if (e.once) {
      const n = (seen.get(e.code) ?? 0) + 1;
      seen.set(e.code, n);
      if (n === 2) emit("OPS-EINMALKODE-MEHRFACH", "Warnung", `${e.code} ist ein Einmalkode, aber mehrfach angegeben.`, "OPS", p.line);
    }
  }
  if (addOns.length > 0 && primaryCount === 0) {
    emit("OPS-ZUSATZKODE-ALLEIN", "Warnung", `Nur Zusatzkodes (${addOns.join(", ")}), kein Primärkode.`, "OPS", c.procedures[0]!.line);
  }
}

export function checkCase(c: Case, lk: Lookup): Finding[] {
  const out: Finding[] = [];
  const emit: Emit = (rule, severity, message, file, line) =>
    out.push({ rule, severity, message, file, line, caseId: c.id, caseKey: c.key });
  checkDiagnoses(c, lk, emit);
  checkProcedures(c, lk, emit);
  return out;
}

export function checkDataset(ds: Dataset, lk: Lookup): Finding[] {
  const out: Finding[] = [];
  for (const d of ds.duplicates) {
    out.push({ rule: "DAT-DOPPELT", severity: "Fehler", caseId: d.id, caseKey: d.key, file: "FALL", line: d.line, message: "Fall steht mehrfach in FALL, nur der erste wird geprüft." });
  }
  for (const o of ds.orphans) {
    out.push({ rule: "DAT-OHNE-FALL", severity: "Fehler", caseId: o.id, caseKey: o.key, file: o.file, line: o.line, message: `${o.file}-Zeile ohne passenden Fall in FALL (IK, Standort, Entgeltbereich, Kennzeichen).` });
  }
  for (const c of ds.cases) out.push(...checkCase(c, lk));
  return out;
}
