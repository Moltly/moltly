"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { FileSpreadsheet, X } from "lucide-react";
import Button from "@/components/ui/Button";
import type { Specimen } from "@/types/molt";
import {
  CSV_FIELD_LABELS,
  buildCsvImport,
  detectDateOrder,
  guessMapping,
  parseCsv,
  specimenKey,
  type CsvField,
  type CsvImportResult,
  type DateOrder,
  type ParsedCsv,
} from "@/lib/csv-import";

interface CsvImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingSpecimens: Specimen[];
  /** Persist the import; resolve with a success message or throw. */
  onImport: (result: CsvImportResult) => Promise<string>;
}

const FIELD_OPTIONS = Object.keys(CSV_FIELD_LABELS) as CsvField[];
const SINGLE_FIELDS: CsvField[] = ["name", "species", "commonName", "sex", "status", "lastMolt", "lastFed"];
const selectClass =
  "w-full px-2 py-1.5 rounded-[var(--radius)] border border-[rgb(var(--border))] bg-[rgb(var(--surface))] text-[rgb(var(--text))] text-sm";

export default function CsvImportModal({ isOpen, onClose, existingSpecimens, onImport }: CsvImportModalProps) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const [csv, setCsv] = useState<ParsedCsv | null>(null);
  const [mapping, setMapping] = useState<CsvField[]>([]);
  const [dateOrder, setDateOrder] = useState<DateOrder>("mdy");
  const [skipExisting, setSkipExisting] = useState(true);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    document.body.style.overflow = "hidden";
    setFileName(null);
    setCsv(null);
    setMapping([]);
    setError(null);
    setSuccess(null);
    return () => {
      document.body.style.overflow = "";
    };
  }, [isOpen]);

  const existingKeys = useMemo(
    () => new Set(existingSpecimens.map((s) => specimenKey(s.name, s.species))),
    [existingSpecimens]
  );

  const result = useMemo(
    () =>
      csv && mapping.length
        ? buildCsvImport(csv, mapping, { dateOrder, existingKeys: skipExisting ? existingKeys : undefined })
        : null,
    [csv, mapping, dateOrder, skipExisting, existingKeys]
  );

  if (!isOpen) return null;

  const hasNameSource = mapping.some((f) => f === "name" || f === "species" || f === "commonName");
  const usesDates = mapping.includes("lastMolt") || mapping.includes("lastFed");

  const handleFile = async (file: File) => {
    setError(null);
    setSuccess(null);
    try {
      const parsed = parseCsv(await file.text());
      if (parsed.headers.length === 0 || parsed.rows.length === 0) {
        throw new Error("That file has no rows. Make sure the first row is column headers.");
      }
      const guessed = guessMapping(parsed.headers);
      const dateValues = parsed.rows.flatMap((row) =>
        guessed.flatMap((f, i) => (f === "lastMolt" || f === "lastFed" ? [row[i]] : []))
      );
      setFileName(file.name);
      setCsv(parsed);
      setMapping(guessed);
      setDateOrder(detectDateOrder(dateValues));
    } catch (err) {
      setCsv(null);
      setError(err instanceof Error ? err.message : "Couldn't read that file.");
    }
  };

  const setField = (index: number, field: CsvField) => {
    setMapping((prev) =>
      prev.map((f, i) => {
        if (i === index) return field;
        // Single-use fields move rather than duplicate.
        if (SINGLE_FIELDS.includes(field) && f === field) return "notesExtra";
        return f;
      })
    );
  };

  const handleImport = async () => {
    if (!result || result.specimens.length === 0) return;
    setImporting(true);
    setError(null);
    try {
      setSuccess(await onImport(result));
      setCsv(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setImporting(false);
    }
  };

  const preview = result?.specimens.slice(0, 5) ?? [];

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={importing ? undefined : onClose} />
      <div className="relative w-full sm:max-w-2xl bg-[rgb(var(--surface))] rounded-t-2xl sm:rounded-2xl border border-[rgb(var(--border))] shadow-[var(--shadow-lg)] max-h-[90dvh] flex flex-col animate-slide-up sm:animate-fade-in">
        <div className="flex items-center justify-between px-4 py-3 border-b border-[rgb(var(--border))]">
          <h2 className="text-lg font-semibold text-[rgb(var(--text))]">Import specimens from CSV</h2>
          <button type="button" onClick={onClose} disabled={importing} className="p-1 rounded-lg hover:bg-[rgb(var(--bg-muted))]">
            <X className="w-5 h-5 text-[rgb(var(--text-soft))]" />
          </button>
        </div>

        <div className="p-4 space-y-4 overflow-y-auto flex-1">
          {error && (
            <div className="p-3 rounded-[var(--radius)] bg-[rgb(var(--danger-soft))] text-[rgb(var(--danger))] text-sm">{error}</div>
          )}
          {success && (
            <div className="p-3 rounded-[var(--radius)] bg-[rgb(var(--success-soft))] text-[rgb(var(--success))] text-sm">{success}</div>
          )}

          <p className="text-sm text-[rgb(var(--text-soft))]">
            Bring in your whole collection at once from a spreadsheet or another app&apos;s export (Exotikeeper, Excel, Google
            Sheets…). The first row must be column headers. You&apos;ll match columns to Moltly fields before anything is saved.
          </p>

          <input
            ref={fileRef}
            type="file"
            accept=".csv,.tsv,.txt,text/csv,text/plain,text/tab-separated-values"
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file) void handleFile(file);
              e.target.value = "";
            }}
          />
          <Button type="button" variant="secondary" onClick={() => fileRef.current?.click()} disabled={importing}>
            <FileSpreadsheet className="w-4 h-4" />
            {fileName ? "Choose a different file" : "Choose CSV file"}
          </Button>
          {fileName && csv && (
            <div className="text-sm text-[rgb(var(--text-soft))]">
              {fileName}: {csv.rows.length} row{csv.rows.length === 1 ? "" : "s"}, {csv.headers.length} columns
            </div>
          )}

          {csv && (
            <>
              <div>
                <h3 className="text-sm font-semibold text-[rgb(var(--text))] mb-2">Match columns</h3>
                <div className="rounded-[var(--radius)] border border-[rgb(var(--border))] divide-y divide-[rgb(var(--border))]">
                  {csv.headers.map((header, i) => {
                    const sample = csv.rows.find((row) => row[i])?.[i] ?? "";
                    return (
                      <div key={i} className="grid grid-cols-1 sm:grid-cols-2 gap-2 p-2 items-center">
                        <div className="min-w-0">
                          <div className="text-sm font-medium text-[rgb(var(--text))] truncate">{header}</div>
                          <div className="text-xs text-[rgb(var(--text-soft))] truncate">{sample ? `e.g. ${sample}` : "(empty)"}</div>
                        </div>
                        <select
                          aria-label={`Field for column ${header}`}
                          value={mapping[i]}
                          onChange={(e) => setField(i, e.target.value as CsvField)}
                          className={selectClass}
                        >
                          {FIELD_OPTIONS.map((f) => (
                            <option key={f} value={f}>
                              {CSV_FIELD_LABELS[f]}
                            </option>
                          ))}
                        </select>
                      </div>
                    );
                  })}
                </div>
                <p className="text-xs text-[rgb(var(--text-soft))] mt-2">
                  Rows without a name use the common name or species instead. &ldquo;Add to notes&rdquo; keeps extra details
                  (IDs, sizes, prices…) in each specimen&apos;s notes so nothing is lost.
                </p>
              </div>

              <div className="space-y-2">
                {usesDates && (
                  <label className="flex items-center justify-between gap-3 text-sm text-[rgb(var(--text))]">
                    <span>Dates like 03/04/2024 mean</span>
                    <select value={dateOrder} onChange={(e) => setDateOrder(e.target.value as DateOrder)} className={selectClass + " max-w-[14rem]"}>
                      <option value="mdy">March 4 (MM/DD/YYYY)</option>
                      <option value="dmy">3 April (DD/MM/YYYY)</option>
                    </select>
                  </label>
                )}
                <label className="flex items-center gap-2 text-sm text-[rgb(var(--text))]">
                  <input type="checkbox" checked={skipExisting} onChange={(e) => setSkipExisting(e.target.checked)} />
                  Skip animals already in Moltly (same name and species)
                </label>
              </div>

              {!hasNameSource ? (
                <div className="p-3 rounded-[var(--radius)] bg-[rgb(var(--danger-soft))] text-[rgb(var(--danger))] text-sm">
                  Map at least one column to Name, Species, or Common name.
                </div>
              ) : result ? (
                <div>
                  <h3 className="text-sm font-semibold text-[rgb(var(--text))] mb-2">Preview</h3>
                  <ul className="text-sm text-[rgb(var(--text))] space-y-1 mb-2">
                    <li>
                      <strong>{result.specimens.length}</strong> specimen{result.specimens.length === 1 ? "" : "s"} will be created
                      {result.specimens.some((s) => s.archived)
                        ? ` (${result.specimens.filter((s) => s.archived).length} archived as sold/deceased)`
                        : ""}
                    </li>
                    {result.entries.length > 0 && (
                      <li>
                        <strong>{result.entries.length}</strong> molt/feeding log entr{result.entries.length === 1 ? "y" : "ies"} from
                        last-molt / last-fed dates
                      </li>
                    )}
                    {result.skippedDuplicates > 0 && <li>{result.skippedDuplicates} skipped as duplicates</li>}
                    {result.skippedEmpty > 0 && <li>{result.skippedEmpty} skipped with no name or species</li>}
                    {result.warnings.map((w) => (
                      <li key={w} className="text-[rgb(var(--text-soft))]">
                        {w}
                      </li>
                    ))}
                  </ul>
                  {preview.length > 0 && (
                    <div className="overflow-x-auto rounded-[var(--radius)] border border-[rgb(var(--border))]">
                      <table className="w-full text-xs">
                        <thead className="bg-[rgb(var(--bg-muted))] text-left text-[rgb(var(--text-soft))]">
                          <tr>
                            <th className="p-2">Name</th>
                            <th className="p-2">Species</th>
                            <th className="p-2">Sex</th>
                            <th className="p-2">Notes</th>
                          </tr>
                        </thead>
                        <tbody className="text-[rgb(var(--text))]">
                          {preview.map((s) => (
                            <tr key={s.tempId} className="border-t border-[rgb(var(--border))] align-top">
                              <td className="p-2 whitespace-nowrap">
                                {s.name}
                                {s.archived ? " (archived)" : ""}
                              </td>
                              <td className="p-2 italic">{s.species ?? "—"}</td>
                              <td className="p-2">{s.sex ?? "—"}</td>
                              <td className="p-2 whitespace-pre-line max-w-[16rem] line-clamp-3">{s.notes ?? "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : null}
            </>
          )}
        </div>

        <div className="border-t border-[rgb(var(--border))] p-4 bg-[rgb(var(--surface))] safe-bottom">
          <div className="flex gap-3">
            <Button type="button" variant="secondary" className="flex-1" onClick={onClose} disabled={importing}>
              {success && !csv ? "Done" : "Cancel"}
            </Button>
            <Button
              type="button"
              variant="primary"
              className="flex-1"
              onClick={() => void handleImport()}
              disabled={importing || !result || !hasNameSource || result.specimens.length === 0}
            >
              {importing
                ? "Importing…"
                : result && hasNameSource
                  ? `Import ${result.specimens.length} specimen${result.specimens.length === 1 ? "" : "s"}`
                  : "Import"}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
