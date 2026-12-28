/** Read and write simple CSV (RFC 4180 quoting). */
export function parseCsv(text: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell === "") quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (quoted) throw new Error("The file has an unclosed quote");
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.some((v) => v.trim()));
  if (!header) throw new Error("The file is empty");
  const names = header.map((h) => h.trim());
  return body.map((r, n) => {
    if (r.length !== names.length) throw new Error(`Row ${n + 1} has ${r.length} columns, expected ${names.length}`);
    return Object.fromEntries(names.map((name, i) => [name, r[i]!.trim()]));
  });
}

export function toCsv(columns: string[], rows: Record<string, string>[]): string {
  const quote = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return [columns, ...rows.map((r) => columns.map((c) => r[c] ?? ""))].map((r) => r.map(quote).join(",")).join("\n") + "\n";
}
