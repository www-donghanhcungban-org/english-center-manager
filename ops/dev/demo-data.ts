// Dữ liệu giả cho bản dev (T-021): 1 trung tâm, 2 cơ sở, 6 lớp, 60 học viên, 8 giáo viên, một tháng điểm danh/chấm công, phiếu học phí
// và giao dịch ngân hàng (khoảng 10% lệch). Đi qua CHÍNH API của ứng dụng (một máy chủ tạm trong tiến trình, cổng ngẫu nhiên trên
// loopback) nên mọi quy tắc nghiệp vụ và phân quyền đều được áp như dùng thật; webhook ký HMAC đúng định dạng SePay.
// Xác định: cùng ngày chạy → cùng dữ liệu (PRNG hạt giống cố định). Chạy lại trên CSDL đã có dữ liệu → bỏ qua, không nhân đôi.
// Chỉ dùng trên CSDL dev dùng một lần (ops/dev/seed.mjs kiểm tên CSDL trước khi gọi); không phải dữ liệu người thật.
import type { AddressInfo } from "node:net";
import type { Db } from "../../src/db.ts";
import { generatePaymentCode } from "../../src/payment-code.ts";
import { signWebhook } from "../../src/sepay/webhook.ts";
import { createApp } from "../../src/server.ts";

export interface DemoOptions {
  email: string; // tài khoản quản lý của trung tâm demo
  password: string;
  sepaySecret: string;
  bankAccount: string; // đã đăng ký cho trung tâm (registerBankAccount)
  now?: Date; // mặc định: bây giờ
}

export interface DemoSummary {
  skipped: boolean;
  month: string;
  branches: number;
  teachers: number;
  classes: number;
  students: number;
  invoices: number;
  transactions: number;
  mismatched: number;
  unpaid: number;
}

const FAMILY = ["Nguyễn", "Trần", "Lê", "Phạm", "Hoàng", "Phan", "Vũ", "Đặng", "Bùi", "Đỗ"];
const MIDDLE = ["Văn", "Thị", "Minh", "Ngọc", "Quốc", "Thanh", "Hữu", "Gia"];
const GIVEN = [
  "An",
  "Bình",
  "Châu",
  "Dũng",
  "Giang",
  "Hà",
  "Hải",
  "Hạnh",
  "Hiếu",
  "Hoa",
  "Khánh",
  "Lan",
  "Linh",
  "Long",
  "Mai",
  "Nam",
  "Phúc",
  "Quân",
  "Trang",
  "Vy",
];
const TEACHERS = ["Cô Lan", "Thầy Hùng", "Cô Mai", "Thầy Đức", "Cô Thảo", "Thầy Khoa", "Cô Ngân", "Cô Hương"];
const NO_ACCENT: Record<string, string> = { Đ: "D", đ: "d" };
const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[Đđ]/g, (c) => NO_ACCENT[c] ?? c);

// mulberry32: xác định, đủ tốt cho dữ liệu giả
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000));

// Ngày trong tuần của các lớp (0 = Chủ nhật).
const SCHEDULES = [
  [1, 3],
  [2, 4],
  [6, 0],
  [1, 4],
  [2, 5],
  [3, 6],
];

const RULES = [
  { type: "monthly", amount_vnd: 1_800_000 },
  { type: "monthly", amount_vnd: 2_200_000 },
  { type: "monthly", amount_vnd: 2_500_000 },
  { type: "course", total_vnd: 9_600_000, months: 6 },
  { type: "per_session", amount_vnd: 220_000 },
  { type: "per_session", amount_vnd: 260_000 },
];

export async function seedDemo(db: Db, opts: DemoOptions): Promise<DemoSummary> {
  const now = opts.now ?? new Date();
  const today = iso(new Date(now.getTime() + 7 * 3600_000)); // ngày Việt Nam
  const monthFirst = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1));
  const month = iso(monthFirst).slice(0, 7); // tháng trước: đã đủ công, phiếu, giao dịch và lương nháp
  const monthStart = `${month}-01`;
  const rnd = prng(20260101);
  const server = createApp(db, { sepaySecret: opts.sepaySecret });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  let token = "";
  const call = async (method: string, path: string, body?: unknown): Promise<Record<string, unknown>> => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json()) as Record<string, unknown>;
    if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status} ${JSON.stringify(json)}`);
    return json;
  };
  const rows = async <T>(path: string): Promise<T[]> => (await call("GET", path)).items as T[];

  try {
    token = String((await call("POST", "/v1/login", { email: opts.email, password: opts.password })).token);
    const existing = await rows<{ id: string }>("/v1/branches");
    const empty = {
      skipped: true,
      month,
      branches: 0,
      teachers: 0,
      classes: 0,
      students: 0,
      invoices: 0,
      transactions: 0,
      mismatched: 0,
      unpaid: 0,
    };
    if (existing.length > 0) return { ...empty, branches: existing.length };

    const branches = [
      String((await call("POST", "/v1/branches", { name: "Cơ sở Cầu Giấy" })).id),
      String((await call("POST", "/v1/branches", { name: "Cơ sở Thanh Xuân" })).id),
    ];
    const teachers: string[] = [];
    for (const name of TEACHERS)
      teachers.push(String((await call("POST", "/v1/teachers", { full_name: name })).id));
    for (const [i, t] of teachers.entries()) {
      await call("POST", `/v1/teachers/${t}/rates`, {
        rate_vnd: 180_000 + i * 15_000,
        effective_from: "2020-01-01",
      });
    }

    // Lịch: từ đầu tháng trước đến 14 ngày sau hôm nay (để màn điểm danh có buổi sắp tới).
    const classes: { id: string; teacher: string; days: string[] }[] = [];
    for (const [i, rule] of RULES.entries()) {
      const wd = SCHEDULES[i] as number[];
      const days: string[] = [];
      for (let d = monthStart; d <= addDays(today, 14); d = addDays(d, 1)) {
        if (wd.includes(new Date(`${d}T00:00:00Z`).getUTCDay())) days.push(d);
      }
      const teacher = teachers[i] as string;
      const id = String(
        (
          await call("POST", "/v1/classes", {
            branch_id: branches[i % 2],
            name: `IELTS ${["Foundation", "Starter", "Pre-Inter", "Intensive", "Kids A", "Kids B"][i]} ${pad(i + 1)}`,
            tuition_rule: rule,
            sessions: days,
            teacher_id: teacher,
            teacher_from: "2020-01-01",
          })
        ).id,
      );
      classes.push({ id, teacher, days });
    }

    // 60 học viên (≥ 16 tuổi, không cần người giám hộ), 10 em mỗi lớp.
    const students: { id: string; name: string; cls: number }[] = [];
    for (let i = 0; i < 60; i++) {
      const name = `${FAMILY[i % 10]} ${MIDDLE[(i * 7) % 8]} ${GIVEN[(i * 3 + Math.floor(i / 10)) % 20]}`;
      const born = `${1996 + (i % 8)}-${pad(1 + (i % 12))}-${pad(1 + (i % 27))}`;
      const id = String(
        (
          await call("POST", "/v1/students", {
            full_name: name,
            birth_date: born,
            branch_id: branches[(i % 6) % 2],
          })
        ).id,
      );
      await call("POST", "/v1/enrollments", {
        student_id: id,
        class_id: (classes[i % 6] as { id: string }).id,
        start_date: monthStart,
      });
      students.push({ id, name, cls: i % 6 });
    }

    // Điểm danh mọi buổi đã qua (≈ 85% có mặt, 8% vắng có phép, 7% vắng không phép); xác nhận công mọi buổi của tháng trước (để khoá lương được ngay); buổi của tháng này
    // để chờ xác nhận (màn Chấm công có hàng chờ). Mỗi năm buổi một buổi do giáo viên dạy thay.
    for (const [ci, c] of classes.entries()) {
      const mine = students.filter((s) => s.cls === ci);
      const past = c.days.filter((d) => d <= today);
      for (const [k, d] of past.entries()) {
        const marks = mine.map((s) => {
          const r = rnd();
          return { student_id: s.id, status: r < 0.85 ? "present" : r < 0.93 ? "excused_notice" : "absent" };
        });
        await call("POST", `/v1/classes/${c.id}/sessions/${d}/attendance`, { marks });
        if (d < `${today.slice(0, 7)}-01`) {
          const sub = k % 5 === 4 ? teachers[(ci + 6) % 8] : c.teacher;
          await call("POST", `/v1/classes/${c.id}/sessions/${d}/confirm`, { teacher_id: sub });
        }
      }
    }

    // Phiếu học phí tháng trước.
    await call("POST", "/v1/invoices/generate", { period: month });
    const invoices = await rows<{
      id: string;
      amount_vnd: number;
      payment_code: string;
      student_id: string;
      status: string;
    }>(`/v1/invoices?period=${month}&status=unpaid`);
    const nameOf = new Map(students.map((s) => [s.id, s.name]));
    const lastDay = Number(
      iso(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0))).slice(8),
    );

    // Giao dịch (chia theo thứ tự phiếu, không ngẫu nhiên, để tỉ lệ đúng): 5/60 phiếu không có tiền về; 5/55 (≈ 9%) giao dịch lệch (thiếu, thừa, không mã, mã lạ); còn lại đúng mã đúng số tiền.
    let seq = Date.now() * 1000;
    let transactions = 0;
    let mismatched = 0;
    let unpaid = 0;
    const send = async (amount: number, content: string, day: number) => {
      seq += 1;
      const raw = JSON.stringify({
        id: seq,
        gateway: "Vietcombank (giả lập)",
        transactionDate: `${month}-${pad(day)} ${pad(8 + Math.floor(rnd() * 11))}:${pad(Math.floor(rnd() * 60))}:${pad(Math.floor(rnd() * 60))}`,
        accountNumber: opts.bankAccount,
        code: null,
        content,
        transferType: "in",
        transferAmount: amount,
        accumulated: 0,
        subAccount: null,
        referenceCode: `DEMO${seq}`,
        description: `BankAPINotify ${content}`,
      });
      const ts = String(Math.floor(Date.now() / 1000));
      const res = await fetch(`${base}/v1/webhooks/sepay`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-sepay-timestamp": ts,
          "x-sepay-signature": signWebhook(opts.sepaySecret, ts, raw),
        },
        body: raw,
      });
      const out = (await res.json()) as { success?: boolean };
      if (res.status !== 200 || out.success !== true)
        throw new Error(`webhook bị từ chối: ${res.status} ${JSON.stringify(out)}`);
      transactions += 1;
    };
    const bad = ["underpaid", "overpaid", "no_code", "unknown_code"];
    let badIndex = 0;
    for (const [idx, inv] of invoices.entries()) {
      const day = 3 + Math.floor(rnd() * (lastDay - 3));
      const who = plain(nameOf.get(inv.student_id) ?? "HOC VIEN").toUpperCase();
      if (idx % 12 === 5) {
        unpaid += 1;
      } else if (idx % 10 === 3) {
        mismatched += 1;
        const kind = bad[badIndex++ % bad.length];
        if (kind === "underpaid")
          await send(Math.max(1000, inv.amount_vnd - 100_000), `${who} ${inv.payment_code}`, day);
        else if (kind === "overpaid") await send(inv.amount_vnd + 50_000, `${who} ${inv.payment_code}`, day);
        else if (kind === "no_code") await send(inv.amount_vnd, `${who} dong hoc phi`, day);
        else await send(inv.amount_vnd, `${who} ${generatePaymentCode()}`, day);
      } else {
        await send(inv.amount_vnd, `${who} ${inv.payment_code}`, day);
      }
    }

    // Lương tháng trước: để ở dạng nháp (có một phụ cấp, một khấu trừ) cho người xem thử khoá kỳ.
    await call("POST", `/v1/payroll/${month}/adjustments`, {
      teacher_id: teachers[0],
      kind: "allowance",
      label: "Phụ cấp chủ nhiệm lớp",
      amount_vnd: 300_000,
    });
    await call("POST", `/v1/payroll/${month}/adjustments`, {
      teacher_id: teachers[1],
      kind: "deduction",
      label: "Tạm ứng tháng trước",
      amount_vnd: 150_000,
    });

    return {
      skipped: false,
      month,
      branches: branches.length,
      teachers: teachers.length,
      classes: classes.length,
      students: students.length,
      invoices: invoices.length,
      transactions,
      mismatched,
      unpaid,
    };
  } finally {
    await new Promise<void>((ok) => server.close(() => ok()));
  }
}
