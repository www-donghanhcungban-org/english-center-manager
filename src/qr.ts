// Bộ mã hoá mã QR tối thiểu, không phụ thuộc ngoài (ISO/IEC 18004): chế độ byte (UTF-8), mức sửa lỗi M, phiên bản 1–10 (tới 213 byte),
// chọn mặt nạ theo điểm phạt. Đủ cho nội dung VietQR (~100–170 ký tự). Dùng ở cổng phụ huynh: QR tạo tại máy chủ — số tiền và mã
// thanh toán không gửi cho dịch vụ vẽ QR bên thứ ba. Kiểm bằng bộ giải mã độc lập ở test/qr.test.ts (không tự kiểm bằng chính mình).

// [số mã sửa lỗi mỗi khối, các nhóm khối [số khối, số byte dữ liệu mỗi khối]] — mức M, theo bảng 9 của chuẩn.
const BLOCKS: Record<number, [number, [number, number][]]> = {
  1: [10, [[1, 16]]],
  2: [16, [[1, 28]]],
  3: [26, [[1, 44]]],
  4: [18, [[2, 32]]],
  5: [24, [[2, 43]]],
  6: [16, [[4, 27]]],
  7: [18, [[4, 31]]],
  8: [
    22,
    [
      [2, 38],
      [2, 39],
    ],
  ],
  9: [
    22,
    [
      [3, 36],
      [2, 37],
    ],
  ],
  10: [
    26,
    [
      [4, 43],
      [1, 44],
    ],
  ],
};
const ALIGN: Record<number, number[]> = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34],
  7: [6, 22, 38],
  8: [6, 24, 42],
  9: [6, 26, 46],
  10: [6, 28, 50],
};
const MAX_VERSION = 10;

export class QrError extends Error {}

// --- GF(256), đa thức 0x11D, và mã Reed–Solomon ---
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255] as number;
}
const mul = (a: number, b: number): number =>
  a === 0 || b === 0 ? 0 : (EXP[(LOG[a] as number) + (LOG[b] as number)] as number);

function generator(degree: number): number[] {
  let g = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      next[j] = (next[j] as number) ^ (g[j] as number);
      next[j + 1] = (next[j + 1] as number) ^ mul(g[j] as number, EXP[i] as number);
    }
    g = next;
  }
  return g;
}

function reedSolomon(data: number[], ecLen: number): number[] {
  const gen = generator(ecLen);
  const rem = new Array<number>(ecLen).fill(0);
  for (const d of data) {
    const factor = d ^ (rem.shift() as number);
    rem.push(0);
    for (let i = 0; i < ecLen; i++) rem[i] = (rem[i] as number) ^ mul(gen[i + 1] as number, factor);
  }
  return rem;
}

// --- dữ liệu → từ mã ---
function pickVersion(byteLen: number): number {
  for (let v = 1; v <= MAX_VERSION; v++) {
    const [, groups] = BLOCKS[v] as [number, [number, number][]];
    const capacity = groups.reduce((n, [count, size]) => n + count * size, 0);
    const header = v < 10 ? 4 + 8 : 4 + 16; // 4 bit chế độ + độ dài
    if (header + byteLen * 8 <= capacity * 8) return v;
  }
  throw new QrError(`nội dung quá dài cho mã QR (${byteLen} byte; tối đa 213)`);
}

function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const [, groups] = BLOCKS[version] as [number, [number, number][]];
  const capacity = groups.reduce((n, [count, size]) => n + count * size, 0);
  const bits: number[] = [];
  const push = (value: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((value >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version < 10 ? 8 : 16);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; out.length < capacity; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

function interleave(data: number[], version: number): number[] {
  const [ecLen, groups] = BLOCKS[version] as [number, [number, number][]];
  const blocks: { data: number[]; ec: number[] }[] = [];
  let at = 0;
  for (const [count, size] of groups) {
    for (let i = 0; i < count; i++) {
      const d = data.slice(at, at + size);
      at += size;
      blocks.push({ data: d, ec: reedSolomon(d, ecLen) });
    }
  }
  const out: number[] = [];
  const longest = Math.max(...blocks.map((b) => b.data.length));
  for (let i = 0; i < longest; i++)
    for (const b of blocks) if (i < b.data.length) out.push(b.data[i] as number);
  for (let i = 0; i < ecLen; i++) for (const b of blocks) out.push(b.ec[i] as number);
  return out;
}

// --- ma trận ---
type Grid = boolean[][];

function bch(value: number, poly: number, bitsOfData: number, total: number): number {
  let v = value << (total - bitsOfData);
  const degree = poly.toString(2).length - 1;
  for (let i = total - 1; i >= degree; i--) if ((v >>> i) & 1) v ^= poly << (i - degree);
  return (value << (total - bitsOfData)) | v;
}

class Matrix {
  readonly version: number;
  readonly size: number;
  readonly cells: Grid;
  readonly reserved: Grid;
  constructor(version: number) {
    this.version = version;
    this.size = 17 + 4 * version;
    this.cells = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
    this.reserved = Array.from({ length: this.size }, () => new Array<boolean>(this.size).fill(false));
  }
  set(r: number, c: number, dark: boolean, reserve = true): void {
    (this.cells[r] as boolean[])[c] = dark;
    if (reserve) (this.reserved[r] as boolean[])[c] = true;
  }
  finder(r0: number, c0: number): void {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const rr = r0 + r;
        const cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= this.size || cc >= this.size) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        this.set(rr, cc, ring !== 2 && ring !== 4);
      }
    }
  }
  functionPatterns(): void {
    this.finder(0, 0);
    this.finder(0, this.size - 7);
    this.finder(this.size - 7, 0);
    for (let i = 8; i < this.size - 8; i++) {
      this.set(6, i, i % 2 === 0);
      this.set(i, 6, i % 2 === 0);
    }
    const pos = ALIGN[this.version] as number[];
    const first = pos[0] as number;
    const last = pos[pos.length - 1] as number;
    for (const r of pos) {
      for (const c of pos) {
        if ((r === first && c === first) || (r === first && c === last) || (r === last && c === first))
          continue; // trùng điểm tìm mẫu
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            this.set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }
    this.set(this.size - 8, 8, true); // ô tối cố định
    for (let i = 0; i < 9; i++) {
      if (i === 6) continue; // ô định thời (8,6) và (6,8) giữ nguyên, không thuộc vùng thông tin định dạng
      this.set(8, i, false);
      this.set(i, 8, false);
    }
    for (let i = 0; i < 8; i++) {
      this.set(8, this.size - 1 - i, false);
      this.set(this.size - 1 - i, 8, false);
    }
    this.set(this.size - 8, 8, true);
    if (this.version >= 7) {
      const info = bch(this.version, 0x1f25, 6, 18);
      for (let i = 0; i < 18; i++) {
        const dark = ((info >>> i) & 1) === 1;
        const a = Math.floor(i / 3);
        const b = this.size - 11 + (i % 3);
        this.set(a, b, dark);
        this.set(b, a, dark);
      }
    }
  }
  place(codewords: number[]): void {
    const bits: boolean[] = [];
    for (const w of codewords) for (let i = 7; i >= 0; i--) bits.push(((w >>> i) & 1) === 1);
    let k = 0;
    let up = true;
    for (let col = this.size - 1; col > 0; col -= 2) {
      if (col === 6) col--; // cột định thời
      for (let i = 0; i < this.size; i++) {
        const r = up ? this.size - 1 - i : i;
        for (const c of [col, col - 1]) {
          if (this.reserved[r]?.[c]) continue;
          this.set(r, c, k < bits.length ? (bits[k] as boolean) : false, false);
          k++;
        }
      }
      up = !up;
    }
  }
  withMask(mask: number): Grid {
    const g = this.cells.map((row) => row.slice());
    for (let r = 0; r < this.size; r++) {
      for (let c = 0; c < this.size; c++) {
        if (this.reserved[r]?.[c]) continue;
        if (maskBit(mask, r, c)) (g[r] as boolean[])[c] = !(g[r] as boolean[])[c];
      }
    }
    const fmt = bch((0b00 << 3) | mask, 0x537, 5, 15) ^ 0x5412; // mức M = 00
    const bit = (i: number) => ((fmt >>> i) & 1) === 1;
    const put = (r: number, c: number, v: boolean) => {
      (g[r] as boolean[])[c] = v;
    };
    for (let i = 0; i <= 5; i++) put(i, 8, bit(i));
    put(7, 8, bit(6));
    put(8, 8, bit(7));
    put(8, 7, bit(8));
    for (let i = 9; i < 15; i++) put(8, 14 - i, bit(i));
    for (let i = 0; i < 8; i++) put(8, this.size - 1 - i, bit(i));
    for (let i = 8; i < 15; i++) put(this.size - 15 + i, 8, bit(i));
    put(this.size - 8, 8, true);
    return g;
  }
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0:
      return (r + c) % 2 === 0;
    case 1:
      return r % 2 === 0;
    case 2:
      return c % 3 === 0;
    case 3:
      return (r + c) % 3 === 0;
    case 4:
      return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5:
      return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6:
      return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default:
      return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penalty(g: Grid): number {
  const n = g.length;
  let score = 0;
  const lines = [...g, ...Array.from({ length: n }, (_, c) => g.map((row) => row[c] as boolean))];
  for (const line of lines) {
    let run = 1;
    for (let i = 1; i <= n; i++) {
      if (i < n && line[i] === line[i - 1]) run++;
      else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    const s = line.map((x) => (x ? "1" : "0")).join("");
    for (const pat of ["10111010000", "00001011101"]) {
      for (let i = s.indexOf(pat); i !== -1; i = s.indexOf(pat, i + 1)) score += 40;
    }
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = g[r]?.[c];
      if (v === g[r]?.[c + 1] && v === g[r + 1]?.[c] && v === g[r + 1]?.[c + 1]) score += 3;
    }
  }
  const dark = g.reduce((t, row) => t + row.filter(Boolean).length, 0);
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

export interface QrCode {
  size: number; // số module mỗi cạnh (chưa gồm vùng yên tĩnh)
  modules: boolean[][];
}

export function encodeQr(text: string): QrCode {
  const bytes = new TextEncoder().encode(text);
  const version = pickVersion(bytes.length);
  const m = new Matrix(version);
  m.functionPatterns();
  m.place(interleave(dataCodewords(bytes, version), version));
  let best: Grid | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (let mask = 0; mask < 8; mask++) {
    const g = m.withMask(mask);
    const s = penalty(g);
    if (s < bestScore) {
      best = g;
      bestScore = s;
    }
  }
  return { size: m.size, modules: best as Grid };
}

// Đường vẽ SVG (một `path`, mỗi module tối là một ô 1×1; gộp theo hàng ngang cho gọn): `M x y h w v1 h-w z`.
export function qrPath(code: QrCode): string {
  const parts: string[] = [];
  for (let r = 0; r < code.size; r++) {
    const row = code.modules[r] as boolean[];
    for (let c = 0; c < code.size; ) {
      if (!row[c]) {
        c++;
        continue;
      }
      let end = c;
      while (end < code.size && row[end]) end++;
      parts.push(`M${c} ${r}h${end - c}v1h-${end - c}z`);
      c = end;
    }
  }
  return parts.join("");
}
