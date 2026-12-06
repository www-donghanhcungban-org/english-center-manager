// Bộ đọc CSV (RFC 4180 rút gọn): dấu phẩy phân cột, ngoặc kép bao ô có dấu phẩy/xuống dòng, `""` là một dấu ngoặc kép,
// BOM đầu tệp và CRLF được chấp nhận. Trả về các dòng ô; dòng trống hoàn toàn bị bỏ. Không đoán dấu phân cách khác.
export class CsvError extends Error {}

export function parseCsv(input: string): string[][] {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let wasQuoted = false;
  const endCell = () => {
    row.push(cell);
    cell = "";
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.length > 1 || row[0] !== "") rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        cell += c;
      }
    } else if (c === '"') {
      if (cell !== "" || wasQuoted) throw new CsvError("dấu ngoặc kép nằm giữa ô");
      quoted = true;
      wasQuoted = true;
    } else if (c === ",") {
      endCell();
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      if (wasQuoted) throw new CsvError("ký tự thừa sau ô trong ngoặc kép");
      cell += c;
    }
  }
  if (quoted) throw new CsvError("thiếu dấu ngoặc kép đóng");
  if (cell !== "" || row.length > 0 || wasQuoted) endRow();
  return rows;
}
