/**
 * Secure Spreadsheet & CSV Export/Import Utility (powered by ExcelJS)
 * Replaces unpatched SheetJS (xlsx) and mitigates CSV/Formula Injection (CWE-1236).
 */

export interface SheetSpec {
  name: string;
  rows: unknown[][];
  colWidths?: number[];
}

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function sanitizeSpreadsheetCell(value: unknown): string | number | boolean {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "boolean") return value;
  const str = String(value);
  // Prefix formula-trigger characters to neutralize Excel/Sheets formula injection
  return FORMULA_PREFIX.test(str) ? `'${str}` : str;
}

export async function exportSheetsToXlsx(
  sheets: SheetSpec[],
  filename: string,
): Promise<void> {
  const ExcelJSModule = await import("exceljs");
  const ExcelJS = ExcelJSModule.default || ExcelJSModule;
  const workbook = new ExcelJS.Workbook();
  workbook.creator = "LabLink";
  workbook.created = new Date();

  for (const spec of sheets) {
    // Excel sheet names max 31 chars, no []:*?/\
    const safeTitle = spec.name.replace(/[[\]:*?/\\]/g, "_").slice(0, 31) || "Sheet";
    const sheet = workbook.addWorksheet(safeTitle);
    for (const row of spec.rows) {
      sheet.addRow(row.map((cell) => sanitizeSpreadsheetCell(cell)));
    }
    if (spec.colWidths && spec.colWidths.length > 0) {
      spec.colWidths.forEach((width, idx) => {
        sheet.getColumn(idx + 1).width = width;
      });
    }
  }

  const buffer = await workbook.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  triggerBrowserDownload(blob, filename);
}

export function exportRowsToCsv(
  rows: Record<string, unknown>[],
  filename: string,
): void {
  if (rows.length === 0) return;
  const headers = Object.keys(rows[0]);
  const encodeCsvCell = (val: unknown) => {
    const safe = String(sanitizeSpreadsheetCell(val)).replace(/"/g, '""');
    return `"${safe}"`;
  };

  const lines = [
    headers.map(encodeCsvCell).join(","),
    ...rows.map((row) => headers.map((h) => encodeCsvCell(row[h])).join(",")),
  ];
  const blob = new Blob([lines.join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  triggerBrowserDownload(blob, filename);
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;

  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out;
}

export async function parseSpreadsheetFile(
  file: File,
): Promise<Record<string, any>[]> {
  const nameLower = file.name.toLowerCase();

  if (nameLower.endsWith(".csv")) {
    const text = await file.text();
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trimEnd())
      .filter((l) => l.length > 0);
    if (lines.length < 2) return [];
    const headers = parseCsvLine(lines[0]).map((h) => h.trim());
    return lines.slice(1).map((line) => {
      const cells = parseCsvLine(line);
      const record: Record<string, any> = {};
      headers.forEach((h, i) => {
        if (h) record[h] = cells[i] ?? "";
      });
      return record;
    });
  }

  if (nameLower.endsWith(".xls") && !nameLower.endsWith(".xlsx")) {
    throw new Error(
      "Legacy binary .xls files are unsupported for security. Please save as .xlsx or .csv.",
    );
  }

  const ExcelJSModule = await import("exceljs");
  const ExcelJS = ExcelJSModule.default || ExcelJSModule;
  const workbook = new ExcelJS.Workbook();
  const arrayBuffer = await file.arrayBuffer();
  await workbook.xlsx.load(arrayBuffer);

  const worksheet = workbook.worksheets[0];
  if (!worksheet) return [];

  const rows: Record<string, any>[] = [];
  let headers: string[] = [];

  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    const values = row.values as unknown[];
    // ExcelJS row.values is 1-indexed (index 0 unused)
    const cells = values.slice(1).map((v) => {
      if (v && typeof v === "object" && "text" in (v as any)) {
        return String((v as any).text ?? "");
      }
      if (v && typeof v === "object" && "result" in (v as any)) {
        return (v as any).result ?? "";
      }
      return v ?? "";
    });

    if (rowNumber === 1) {
      headers = cells.map((c) => String(c).trim());
      return;
    }

    const record: Record<string, any> = {};
    headers.forEach((h, i) => {
      if (h) record[h] = cells[i] ?? "";
    });
    rows.push(record);
  });

  return rows;
}

function triggerBrowserDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
