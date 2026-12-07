import type { BookingForm, CellV } from "@/lib/bookingForm";

/** The booking form as write-excel-file wants it (the same library as Experiences > Export to spreadsheet). */
export function toXlsx(form: BookingForm) {
  const cell = (x: CellV | null) => {
    if (!x) return null;
    const style: Record<string, unknown> = {};
    if (x.bold) style.fontWeight = "bold";
    if (x.color) style.color = x.color;
    if (x.bg) style.backgroundColor = x.bg;
    if (x.span) style.span = x.span;
    if (x.size) style.fontSize = x.size;
    if (x.wrap) style.wrap = true;
    if (x.height) style.height = x.height;
    style.alignVertical = "top";
    if (x.v instanceof Date) return { type: Date, value: x.v, format: x.format ?? "dd/mm/yyyy", ...style };
    if (typeof x.v === "number") return { type: Number, value: x.v, ...(x.format ? { format: x.format } : {}), ...style };
    return { type: String, value: x.v == null ? "" : String(x.v), ...style };
  };
  return {
    data: form.sheets.map((s) => (s.rows.length ? s.rows : [[]]).map((r) => r.map(cell))),
    options: {
      sheets: form.sheets.map((s) => s.name),
      columns: form.sheets.map((s) => s.widths.map((width) => ({ width }))),
      stickyRowsCount: 3,
      fontFamily: "Arial",
      fontSize: 10,
    },
  };
}

/** The .xlsx file, made in the browser. */
export async function bookingFormBlob(form: BookingForm): Promise<Blob> {
  const { default: writeXlsxFile } = await import("write-excel-file");
  const { data, options } = toXlsx(form);
  return (await writeXlsxFile(data as never, options as never)) as unknown as Blob;
}

export function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function toBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
