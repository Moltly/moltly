import type { MoltEntry, Specimen, SpecimenSex } from "@/types/molt";

/** Fields a CSV column can be mapped to. */
export type CsvField =
  | "name"
  | "genus"
  | "species"
  | "commonName"
  | "sex"
  | "notes"
  | "status"
  | "lastMolt"
  | "lastFed"
  | "notesExtra" // append "Header: value" to notes
  | "ignore";

export const CSV_FIELD_LABELS: Record<CsvField, string> = {
  name: "Name",
  genus: "Genus (joined with species)",
  species: "Species (scientific)",
  commonName: "Common name",
  sex: "Sex",
  notes: "Notes",
  status: "Status (sold/deceased → archived)",
  lastMolt: "Last molt date → molt log",
  lastFed: "Last fed date → feeding log",
  notesExtra: "Add to notes",
  ignore: "Ignore",
};

/** Fields that may only be mapped from a single column. */
export const SINGLE_FIELDS: CsvField[] = ["name", "genus", "species", "commonName", "sex", "status", "lastMolt", "lastFed"];

export type DateOrder = "mdy" | "dmy";

export type ParsedCsv = { headers: string[]; rows: string[][] };

const MAX_NAME = 160;
const MAX_SPECIES = 160;
const MAX_NOTES = 4000;
const MAX_REASON = 4000;

/** RFC 4180-ish parser: quoted fields, escaped quotes, CRLF/LF, BOM, and comma/semicolon/tab delimiters. */
export function parseCsv(text: string): ParsedCsv {
  const input = text.replace(/^﻿/, "");
  const delimiter = detectDelimiter(input);
  const records: string[][] = [];
  let field = "";
  let record: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      record.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && input[i + 1] === "\n") i++;
      record.push(field);
      records.push(record);
      record = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || record.length > 0) {
    record.push(field);
    records.push(record);
  }

  const nonEmpty = records.filter((r) => r.some((cell) => cell.trim() !== ""));
  if (nonEmpty.length === 0) return { headers: [], rows: [] };

  const headers = nonEmpty[0].map((h, i) => h.trim() || `Column ${i + 1}`);
  const rows = nonEmpty.slice(1).map((r) => {
    const padded = r.slice(0, headers.length).map((cell) => cell.trim());
    while (padded.length < headers.length) padded.push("");
    return padded;
  });
  return { headers, rows };
}

function detectDelimiter(text: string): string {
  // Look at the header line only (outside of quotes).
  let line = "";
  let inQuotes = false;
  for (const ch of text) {
    if (ch === '"') inQuotes = !inQuotes;
    if (!inQuotes && (ch === "\n" || ch === "\r")) break;
    if (!inQuotes) line += ch;
  }
  const counts: [string, number][] = [",", ";", "\t"].map((d) => [d, line.split(d).length - 1]);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

const normalizeHeader = (h: string) => h.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

const HEADER_ALIASES: [CsvField, RegExp][] = [
  ["lastMolt", /\b(last (molt|moult|shed)(ed)?|(molt|moult|shed) date)\b/],
  ["lastFed", /\b(last (fed|feed|feeding|meal)|(feeding|fed|feed) date)\b/],
  ["commonName", /\bcommon( name)?\b/],
  ["genus", /\bgenus\b(?! species)/],
  ["species", /\b(species|scientific( name)?|latin( name)?|taxon|genus species)\b/],
  ["sex", /\b(sex|gender)\b/],
  ["status", /\b(status|state|archived|deceased|sold)\b/],
  ["notes", /\b(notes?|comments?|description|remarks)\b/],
  ["name", /\b(name|nickname|pet name|animal name|specimen|animal|id|identifier|tag|label)\b/],
];

/** Guess a field for each header. Each single-use field is assigned at most once. */
export function guessMapping(headers: string[]): CsvField[] {
  const used = new Set<CsvField>();
  const mapping: CsvField[] = headers.map(() => "notesExtra");
  // Exact-ish matches first so "Name" wins over "Animal ID".
  const exact: Partial<Record<string, CsvField>> = {
    name: "name",
    "pet name": "name",
    nickname: "name",
    genus: "genus",
    species: "species",
    "scientific name": "species",
    "common name": "commonName",
    sex: "sex",
    gender: "sex",
    notes: "notes",
    status: "status",
  };
  headers.forEach((h, i) => {
    const f = exact[normalizeHeader(h)];
    if (f && !used.has(f)) {
      mapping[i] = f;
      used.add(f);
    }
  });
  headers.forEach((h, i) => {
    if (mapping[i] !== "notesExtra") return;
    const norm = normalizeHeader(h);
    for (const [field, re] of HEADER_ALIASES) {
      if (re.test(norm) && (!SINGLE_FIELDS.includes(field) || !used.has(field))) {
        if (field === "notes" && used.has("notes")) continue;
        mapping[i] = field;
        used.add(field);
        break;
      }
    }
  });
  return mapping;
}

export function normalizeSex(raw: string): SpecimenSex | undefined {
  const v = raw.trim().toLowerCase();
  if (!v) return undefined;
  // Keeper shorthand: 1.0 = male, 0.1 = female, 0.0.1 = unsexed
  if (/^(m|male|man|boy|♂|1\.0(\.0)?|mm|mature male)$/.test(v) || v.startsWith("male")) return "Male";
  if (/^(f|female|woman|girl|♀|0\.1(\.0)?|mf|mature female)$/.test(v) || v.startsWith("female")) return "Female";
  if (/^(u|unsexed|0\.0\.1|juvenile|juv|sling|n\/a|na|none)$/.test(v) || v.startsWith("unsex")) return "Unsexed";
  if (/^(unknown|\?|unk|suspected.*)$/.test(v)) return "Unknown";
  if (/\bmale\b/.test(v) && !/\bfemale\b/.test(v)) return "Male";
  if (/\bfemale\b/.test(v)) return "Female";
  return "Unknown";
}

const ARCHIVE_STATUS = /\b(dead|deceased|died|passed|rip|sold|traded|trade|rehomed|given away|escaped|lost|gone|archived|former|inactive)\b/;

const ACTIVE_STATUS = /^(active|alive|current|owned|in collection|collection|yes|ok|healthy)$/;

export function isArchivedStatus(raw: string): boolean {
  return ARCHIVE_STATUS.test(raw.trim().toLowerCase());
}

/** Infer whether slash/dash dates in the given values are day-first. Defaults to month-first. */
export function detectDateOrder(values: string[]): DateOrder {
  for (const v of values) {
    const m = v.trim().match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/);
    if (!m) continue;
    if (Number(m[1]) > 12) return "dmy";
    if (Number(m[2]) > 12) return "mdy";
  }
  return "mdy";
}

/** Returns YYYY-MM-DD or undefined. */
export function parseDate(raw: string, order: DateOrder): string | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  const iso = v.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) return toIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const loc = v.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2,4})/);
  if (loc) {
    let year = Number(loc[3]);
    if (year < 100) year += year > 50 ? 1900 : 2000;
    const [a, b] = [Number(loc[1]), Number(loc[2])];
    return order === "dmy" ? toIso(year, b, a) : toIso(year, a, b);
  }
  // Textual dates like "Mar 4, 2024" or "4 March 2024"
  const parsed = new Date(v);
  if (!Number.isNaN(parsed.getTime())) {
    return toIso(parsed.getFullYear(), parsed.getMonth() + 1, parsed.getDate());
  }
  return undefined;
}

function toIso(y: number, m: number, d: number): string | undefined {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2200) return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCMonth() !== m - 1) return undefined;
  return date.toISOString().slice(0, 10);
}

/** "Avicularia" + "avicularia morphotype 1" → "Avicularia avicularia morphotype 1". */
export function joinGenusSpecies(genus: string, species: string): string | undefined {
  const g = genus.trim();
  const sp = species.trim();
  if (!g) return sp || undefined;
  const cappedGenus = g.charAt(0).toUpperCase() + g.slice(1);
  if (!sp) return cappedGenus;
  // Species column already holds the full binomial ("Avicularia avicularia"). Case-sensitive on
  // purpose: genus is capitalized, epithets aren't, and tautonyms make the lowercase test ambiguous.
  if (sp.startsWith(cappedGenus + " ")) return sp;
  return `${cappedGenus} ${sp}`;
}

const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max - 1) + "…" : s);

export type CsvImportSpecimen = {
  /** Temporary id used to link generated log entries to this specimen. */
  tempId: string;
  name: string;
  species?: string;
  sex?: SpecimenSex;
  notes?: string;
  archived: boolean;
  archivedReason?: string;
};

export type CsvImportEntry = {
  tempSpecimenId: string;
  specimen: string;
  species?: string;
  entryType: "molt" | "feeding";
  date: string;
};

export type CsvImportResult = {
  specimens: CsvImportSpecimen[];
  entries: CsvImportEntry[];
  skippedDuplicates: number;
  skippedEmpty: number;
  warnings: string[];
};

export type BuildOptions = {
  dateOrder: DateOrder;
  /** name::species keys (lowercased) that already exist; matching rows are skipped. */
  existingKeys?: Set<string>;
};

export const specimenKey = (name: string, species?: string) =>
  `${name.trim().toLowerCase()}::${(species ?? "").trim().toLowerCase()}`;

export function buildCsvImport(csv: ParsedCsv, mapping: CsvField[], options: BuildOptions): CsvImportResult {
  const col = (field: CsvField) => mapping.indexOf(field);
  const idx = {
    name: col("name"),
    genus: col("genus"),
    species: col("species"),
    commonName: col("commonName"),
    sex: col("sex"),
    status: col("status"),
    lastMolt: col("lastMolt"),
    lastFed: col("lastFed"),
  };
  const noteCols = mapping.map((f, i) => (f === "notes" ? i : -1)).filter((i) => i >= 0);
  const extraCols = mapping.map((f, i) => (f === "notesExtra" ? i : -1)).filter((i) => i >= 0);

  const result: CsvImportResult = { specimens: [], entries: [], skippedDuplicates: 0, skippedEmpty: 0, warnings: [] };
  const seen = new Set(options.existingKeys ?? []);
  let badDates = 0;

  csv.rows.forEach((row, rowIndex) => {
    const get = (i: number) => (i >= 0 ? row[i] ?? "" : "");
    const species = joinGenusSpecies(get(idx.genus), get(idx.species));
    const commonName = get(idx.commonName) || undefined;
    const name = get(idx.name) || commonName || species;
    if (!name) {
      result.skippedEmpty += 1;
      return;
    }

    const key = specimenKey(name, species);
    if (seen.has(key)) {
      result.skippedDuplicates += 1;
      return;
    }
    seen.add(key);

    const noteParts: string[] = [];
    for (const i of noteCols) if (get(i)) noteParts.push(get(i));
    if (commonName && commonName !== name) noteParts.push(`Common name: ${commonName}`);
    for (const i of extraCols) if (get(i)) noteParts.push(`${csv.headers[i]}: ${get(i)}`);

    const status = get(idx.status);
    const archived = status ? isArchivedStatus(status) : false;
    if (status && !archived && !ACTIVE_STATUS.test(status.trim().toLowerCase())) noteParts.push(`Status: ${status}`);

    const tempId = `csv-${rowIndex}`;
    const specimenName = clip(name, MAX_NAME);
    const specimenSpecies = species ? clip(species, MAX_SPECIES) : undefined;
    result.specimens.push({
      tempId,
      name: specimenName,
      species: specimenSpecies,
      sex: idx.sex >= 0 ? normalizeSex(get(idx.sex)) : undefined,
      notes: noteParts.length ? clip(noteParts.join("\n"), MAX_NOTES) : undefined,
      archived,
      archivedReason: archived ? clip(status, MAX_REASON) : undefined,
    });

    const addEntry = (colIndex: number, entryType: "molt" | "feeding") => {
      const raw = get(colIndex);
      if (!raw) return;
      const date = parseDate(raw, options.dateOrder);
      if (!date) {
        badDates += 1;
        return;
      }
      // Molt entries require a species.
      if (entryType === "molt" && !specimenSpecies) return;
      result.entries.push({ tempSpecimenId: tempId, specimen: specimenName, species: specimenSpecies, entryType, date });
    };
    addEntry(idx.lastMolt, "molt");
    addEntry(idx.lastFed, "feeding");
  });

  if (badDates > 0) {
    result.warnings.push(`${badDates} date${badDates === 1 ? "" : "s"} couldn't be read and were skipped.`);
  }
  const moltsWithoutSpecies =
    idx.lastMolt >= 0
      ? result.specimens.filter((s) => !s.species && csv.rows[Number(s.tempId.slice(4))]?.[idx.lastMolt]).length
      : 0;
  if (moltsWithoutSpecies > 0) {
    result.warnings.push(`${moltsWithoutSpecies} molt date${moltsWithoutSpecies === 1 ? "" : "s"} skipped because the animal has no species.`);
  }
  return result;
}

/** Payload for POST /api/import (sync mode). The server links entries to specimens via the temp ids. */
export function toServerImportPayload(result: CsvImportResult) {
  return {
    specimens: result.specimens.map((s) => ({
      id: s.tempId,
      name: s.name,
      species: s.species,
      sex: s.sex,
      notes: s.notes,
      archived: s.archived,
      archivedAt: s.archived ? new Date().toISOString().slice(0, 10) : undefined,
      archivedReason: s.archivedReason,
    })),
    entries: result.entries.map((e) => ({
      specimenId: e.tempSpecimenId,
      specimen: e.specimen,
      species: e.species,
      entryType: e.entryType,
      stage: e.entryType === "molt" ? "Molt" : undefined,
      date: e.date,
      notes: "Imported from CSV",
    })),
  };
}

const newId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;

/** Local (guest mode) records ready to append to state. */
export function toLocalRecords(result: CsvImportResult): { specimens: Specimen[]; entries: MoltEntry[] } {
  const now = new Date().toISOString();
  const idMap = new Map<string, string>();
  const specimens: Specimen[] = result.specimens.map((s) => {
    const id = newId();
    idMap.set(s.tempId, id);
    return {
      id,
      name: s.name,
      species: s.species,
      sex: s.sex,
      notes: s.notes,
      pairingStatus: "none",
      attachments: [],
      archived: s.archived,
      archivedAt: s.archived ? now : undefined,
      archivedReason: s.archivedReason,
      createdAt: now,
      updatedAt: now,
    };
  });
  const entries: MoltEntry[] = result.entries.map((e) => ({
    id: newId(),
    entryType: e.entryType,
    specimenId: idMap.get(e.tempSpecimenId),
    specimen: e.specimen,
    species: e.species,
    date: e.date,
    stage: e.entryType === "molt" ? "Molt" : undefined,
    notes: "Imported from CSV",
    attachments: [],
    createdAt: now,
    updatedAt: now,
  }));
  return { specimens, entries };
}
