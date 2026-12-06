// Contract: (1) contract/openapi.json không đổi KHÔNG tương thích so với contract/baseline.json (bản đã phát hành):
// không bỏ đường/phương thức/mã phản hồi thành công, không bỏ trường bắt buộc của phản hồi, không đổi kiểu, không thêm
// trường bắt buộc vào request. Thêm mới thì được; phát hành bản mới → chép openapi.json đè baseline.json trong cùng PR.
// (2) Phản hồi thật của server có đủ trường bắt buộc đúng kiểu như openapi.json khai.
//
// Giới hạn đã biết (AUD-TEST-086) — bộ so này là tập con của OpenAPI, KHÔNG bắt được:
// - phản hồi: `responseBreaks` chỉ đi theo thuộc tính trong `required` (và `items`) — đổi kiểu/bỏ thuộc tính TUỲ CHỌN mà
//   client cũ vẫn đọc, thu hẹp/đổi `enum`, đổi `format`/`pattern`/`nullable`, thêm giá trị client cũ không biết;
// - request: thắt chặt ràng buộc (`enum`, `maxLength`, `minimum`, `pattern`, `additionalProperties: false`);
// - `oneOf`/`anyOf`/`allOf`, `headers`, tham số path/query, content type khác `application/json`, mã phản hồi mới;
// - `conforms` (khi chạy) chỉ kiểm trường bắt buộc + `type`, chỉ trên các phản hồi test gọi tới.
// Cần đủ hơn → dùng bộ so OpenAPI chuyên dụng (vd oasdiff) ở CI của dự án; review diff `contract/` vẫn bắt buộc.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Db } from "../src/db.ts";
import { registerBankAccount, signWebhook } from "../src/sepay/webhook.ts";
import { call, dropDatabase, freshDatabase, loginAs, loginBurst, seedTenant, serve } from "./helpers.ts";

type Schema = {
  $ref?: string;
  type?: string;
  required?: string[];
  properties?: Record<string, Schema>;
  items?: Schema;
};
type Op = {
  requestBody?: { content: Record<string, { schema: Schema }> };
  responses: Record<string, { content?: Record<string, { schema: Schema }> }>;
};
type Doc = { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, Schema> } };

const load = (f: string): Doc =>
  JSON.parse(readFileSync(new URL(`../contract/${f}`, import.meta.url), "utf8")) as Doc;
const current = load("openapi.json");
const baseline = load("baseline.json");

function resolve(doc: Doc, s: Schema): Schema {
  return s.$ref ? resolve(doc, doc.components.schemas[s.$ref.split("/").pop() ?? ""] ?? {}) : s;
}

function bodySchema(
  doc: Doc,
  part: { content?: Record<string, { schema: Schema }> } | undefined,
): Schema | null {
  const s = part?.content?.["application/json"]?.schema;
  return s ? resolve(doc, s) : null;
}

// Trả danh sách vi phạm khi `next` không còn đáp ứng được người dùng của `prev` (phản hồi) — đệ quy theo thuộc tính.
function responseBreaks(prev: Schema | null, next: Schema | null, at: string): string[] {
  if (!prev) return [];
  if (!next) return [`${at}: mất schema`];
  const p = resolve(baseline, prev);
  const n = resolve(current, next);
  if (p.type !== n.type) return [`${at}: đổi kiểu ${p.type} → ${n.type}`];
  const out: string[] = [];
  for (const key of p.required ?? []) {
    if (!(n.required ?? []).includes(key)) out.push(`${at}.${key}: không còn bắt buộc/bị bỏ`);
    out.push(...responseBreaks(p.properties?.[key] ?? null, n.properties?.[key] ?? null, `${at}.${key}`));
  }
  if (p.items) out.push(...responseBreaks(p.items, n.items ?? null, `${at}[]`));
  return out;
}

// Request: client cũ gửi theo `prev` phải còn hợp lệ với `next` — không thêm trường bắt buộc, không đổi kiểu trường đã
// có (kể cả trường tuỳ chọn, đệ quy theo thuộc tính và phần tử mảng).
function requestBreaks(prev: Schema | null, next: Schema | null, at: string): string[] {
  if (!next) return [];
  const n = resolve(current, next);
  const p = prev ? resolve(baseline, prev) : null;
  if (p && p.type !== n.type) return [`${at}: request đổi kiểu ${p.type} → ${n.type}`];
  const added = (n.required ?? []).filter((k) => !(p?.required ?? []).includes(k));
  const out = added.map((k) => `${at}.${k}: request thêm trường bắt buộc`);
  for (const [key, sub] of Object.entries(p?.properties ?? {})) {
    const nextSub = n.properties?.[key];
    if (nextSub) out.push(...requestBreaks(sub, nextSub, `${at}.${key}`));
  }
  if (p?.items && n.items) out.push(...requestBreaks(p.items, n.items, `${at}[]`));
  return out;
}

function breakingChanges(): string[] {
  const out: string[] = [];
  for (const [path, ops] of Object.entries(baseline.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      const next = current.paths[path]?.[method];
      if (!next) {
        out.push(`${method.toUpperCase()} ${path}: bị bỏ`);
        continue;
      }
      const at = `${method.toUpperCase()} ${path}`;
      out.push(
        ...requestBreaks(bodySchema(baseline, op.requestBody), bodySchema(current, next.requestBody), at),
      );
      for (const [code, resp] of Object.entries(op.responses)) {
        if (!next.responses[code]) {
          out.push(`${at} ${code}: mã phản hồi bị bỏ`);
          continue;
        }
        out.push(
          ...responseBreaks(
            bodySchema(baseline, resp),
            bodySchema(current, next.responses[code]),
            `${at} ${code}`,
          ),
        );
      }
    }
  }
  return out;
}

function conforms(schema: Schema, value: unknown, at: string): string[] {
  const s = resolve(current, schema);
  const kind = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  if (s.type === "integer") {
    return Number.isInteger(value) ? [] : [`${at}: cần integer, nhận ${kind}`];
  }
  if (s.type && s.type !== kind) return [`${at}: cần ${s.type}, nhận ${kind}`];
  const out: string[] = [];
  const obj = (value ?? {}) as Record<string, unknown>;
  for (const key of s.required ?? []) {
    if (!(key in obj)) out.push(`${at}.${key}: thiếu`);
    else if (s.properties?.[key]) out.push(...conforms(s.properties[key], obj[key], `${at}.${key}`));
  }
  if (s.items && Array.isArray(value)) {
    for (const [i, v] of value.entries()) out.push(...conforms(s.items, v, `${at}[${i}]`));
  }
  return out;
}

function schemaFor(path: string, method: string, status: number): Schema {
  const s = current.paths[path]?.[method]?.responses[String(status)]?.content?.["application/json"]?.schema;
  if (!s) throw new Error(`${method} ${path} ${status}: không có trong contract`);
  return s;
}

describe("contract tĩnh", () => {
  it("không thay đổi không tương thích so với baseline", () => {
    expect(breakingChanges()).toEqual([]);
  });
});

describe("contract khi chạy", () => {
  let db: Db;
  let name: string;
  let base: string;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ db, name } = await freshDatabase());
    ({ base, close } = await serve(db));
  });

  afterAll(async () => {
    await close();
    await dropDatabase(db, name);
  });

  it("mọi phản hồi khớp schema đã khai", async () => {
    const t = await seedTenant(db, "c");
    const checks: [string, string, string, unknown?][] = [
      ["/healthz", "get", "/healthz"],
      ["/v1/login", "post", "/v1/login", { email: t.email, password: t.password }],
      ["/v1/login", "post", "/v1/login", { email: t.email, password: "sai" }],
      ["/v1/notes", "get", "/v1/notes"], // không token → 401
    ];
    const problems: string[] = [];
    for (const [spec, method, path, body] of checks) {
      const r = await call(base, method.toUpperCase(), path, body);
      problems.push(...conforms(schemaFor(spec, method, r.status), r.json, `${method} ${path} ${r.status}`));
    }
    const token = await loginAs(base, t);
    const created = await call(base, "POST", "/v1/notes", { body: "c" }, token);
    problems.push(...conforms(schemaFor("/v1/notes", "post", created.status), created.json, "post notes"));
    const bad = await call(base, "POST", "/v1/notes", { body: "" }, token);
    problems.push(...conforms(schemaFor("/v1/notes", "post", bad.status), bad.json, "post notes 422"));
    const list = await call(base, "GET", "/v1/notes", undefined, token);
    problems.push(...conforms(schemaFor("/v1/notes", "get", list.status), list.json, "get notes"));
    const one = await call(base, "GET", `/v1/notes/${String(created.json.id)}`, undefined, token);
    problems.push(...conforms(schemaFor("/v1/notes/{id}", "get", one.status), one.json, "get note"));
    const missing = await call(
      base,
      "GET",
      "/v1/notes/00000000-0000-4000-8000-000000000000",
      undefined,
      token,
    );
    problems.push(
      ...conforms(schemaFor("/v1/notes/{id}", "get", missing.status), missing.json, "get note 404"),
    );
    expect(problems).toEqual([]);
    expect([created.status, bad.status, list.status, one.status, missing.status]).toEqual([
      201, 422, 200, 200, 404,
    ]);
  });

  it("các endpoint danh mục khớp schema đã khai", async () => {
    const t = await seedTenant(db, "e");
    const token = await loginAs(base, t);
    const problems: string[] = [];
    const check = async (spec: string, method: string, path: string, body?: unknown, want?: number) => {
      const r = await call(base, method.toUpperCase(), path, body, token);
      if (want !== undefined && r.status !== want) problems.push(`${method} ${path}: ${r.status} ≠ ${want}`);
      problems.push(...conforms(schemaFor(spec, method, r.status), r.json, `${method} ${path} ${r.status}`));
      return r.json;
    };
    await check("/v1/me", "get", "/v1/me", undefined, 200);
    const br = await check("/v1/branches", "post", "/v1/branches", { name: "CS" }, 201);
    await check("/v1/branches", "get", "/v1/branches", undefined, 200);
    await check("/v1/branches", "post", "/v1/branches", { name: "" }, 422);
    const cls = await check(
      "/v1/classes",
      "post",
      "/v1/classes",
      {
        branch_id: br.id,
        name: "L",
        tuition_rule: { type: "monthly", amount_vnd: 1 },
        sessions: ["2027-01-02"],
      },
      201,
    );
    await check("/v1/classes", "get", "/v1/classes", undefined, 200);
    await check("/v1/classes/{id}", "get", `/v1/classes/${String(cls.id)}`, undefined, 200);
    await check("/v1/classes/{id}", "get", "/v1/classes/khong-co", undefined, 404);
    const st = await check(
      "/v1/students",
      "post",
      "/v1/students",
      { full_name: "A", birth_date: "2000-01-01", branch_id: br.id },
      201,
    );
    await check("/v1/students", "get", "/v1/students", undefined, 200);
    await check("/v1/students/{id}", "get", `/v1/students/${String(st.id)}`, undefined, 200);
    await check(
      "/v1/enrollments",
      "post",
      "/v1/enrollments",
      { student_id: st.id, class_id: cls.id, start_date: "2027-01-01" },
      201,
    );
    await check("/v1/teachers", "post", "/v1/teachers", { full_name: "GV" }, 201);
    await check("/v1/teachers", "get", "/v1/teachers", undefined, 200);
    await check(
      "/v1/students/import",
      "post",
      "/v1/students/import",
      { csv: "full_name,birth_date,branch_id\nB,2000-01-01,x", branch_id: br.id },
      200,
    );
    await check(
      "/v1/users",
      "post",
      "/v1/users",
      { email: "p@example.test", password: "mat-khau-dai-dai", role: "parent" },
      201,
    );
    // kế toán (T-010)
    const enrId = String(
      (
        await call(
          base,
          "POST",
          "/v1/enrollments",
          {
            student_id: (
              await check(
                "/v1/students",
                "post",
                "/v1/students",
                { full_name: "K", birth_date: "2000-01-01", branch_id: br.id },
                201,
              )
            ).id,
            class_id: cls.id,
            start_date: "2027-01-01",
          },
          token,
        )
      ).json.id,
    );
    await check(
      "/v1/enrollments/{id}/discounts",
      "post",
      `/v1/enrollments/${enrId}/discounts`,
      { kind: "percent", value: 10, label: "x" },
      201,
    );
    await check(
      "/v1/enrollments/{id}/discounts",
      "post",
      `/v1/enrollments/${enrId}/discounts`,
      { kind: "percent", value: 101, label: "x" },
      422,
    );
    await check("/v1/invoices/generate", "post", "/v1/invoices/generate", { period: "2027-01" }, 200);
    await check("/v1/invoices/generate", "post", "/v1/invoices/generate", { period: "bad" }, 422);
    const invs = await check("/v1/invoices", "get", "/v1/invoices?period=2027-01", undefined, 200);
    const first = (invs.items as { id: string; student_id: string }[])[0] as {
      id: string;
      student_id: string;
    };
    await check("/v1/students/{id}/ledger", "get", `/v1/students/${first.student_id}/ledger`, undefined, 200);
    await check("/v1/students/{id}/ledger", "get", "/v1/students/khong-co/ledger", undefined, 404);
    await check("/v1/receivables", "get", "/v1/receivables", undefined, 200);
    await check("/v1/invoices/{id}/void", "post", `/v1/invoices/${first.id}/void`, undefined, 200);
    await check("/v1/invoices/{id}/void", "post", "/v1/invoices/khong-co/void", undefined, 404);
    // điểm danh (T-017): một học viên đã học từ 2020 và hai buổi — một đã qua, một ở tương lai xa
    const att = await check(
      "/v1/students",
      "post",
      "/v1/students",
      { full_name: "D", birth_date: "2000-01-01", branch_id: br.id },
      201,
    );
    await call(
      base,
      "POST",
      "/v1/enrollments",
      { student_id: att.id, class_id: cls.id, start_date: "2020-01-01" },
      token,
    );
    const cp = `/v1/classes/${String(cls.id)}`;
    await check(
      "/v1/classes/{id}/sessions",
      "post",
      `${cp}/sessions`,
      { dates: ["2026-01-05", "2099-01-05"] },
      200,
    );
    await check("/v1/classes/{id}/sessions", "post", `${cp}/sessions`, { dates: [] }, 422);
    await check(
      "/v1/classes/{id}/sessions",
      "post",
      "/v1/classes/khong-co/sessions",
      { dates: ["2026-01-05"] },
      404,
    );
    await check("/v1/sessions", "get", "/v1/sessions?from=2026-01-01&to=2026-01-31", undefined, 200);
    await check("/v1/sessions", "get", "/v1/sessions?from=hom-nay", undefined, 422);
    const detail = await check(
      "/v1/classes/{id}/sessions/{day}",
      "get",
      `${cp}/sessions/2026-01-05`,
      undefined,
      200,
    );
    expect((detail.roster as unknown[]).length).toBe(1);
    await check("/v1/classes/{id}/sessions/{day}", "get", `${cp}/sessions/2026-01-06`, undefined, 404);
    const marks = { marks: [{ student_id: att.id, status: "present" }] };
    await check(
      "/v1/classes/{id}/sessions/{day}/attendance",
      "post",
      `${cp}/sessions/2026-01-05/attendance`,
      marks,
      200,
    );
    await check(
      "/v1/classes/{id}/sessions/{day}/attendance",
      "post",
      `${cp}/sessions/2026-01-05/attendance`,
      { marks: [] },
      422,
    );
    await check(
      "/v1/classes/{id}/sessions/{day}/attendance",
      "post",
      `${cp}/sessions/2099-01-05/attendance`,
      marks,
      409,
    );
    await check(
      "/v1/classes/{id}/sessions/{day}/attendance",
      "post",
      `${cp}/sessions/2026-01-06/attendance`,
      marks,
      404,
    );
    // chấm công (T-018): quản lý có giáo viên được phân công qua lớp mới tạo
    const tch = await check("/v1/teachers", "post", "/v1/teachers", { full_name: "GV chấm công" }, 201);
    const cls2 = await check(
      "/v1/classes",
      "post",
      "/v1/classes",
      {
        branch_id: br.id,
        name: "L2",
        tuition_rule: { type: "monthly", amount_vnd: 1 },
        sessions: ["2026-01-05", "2099-01-05"],
        teacher_id: tch.id,
        teacher_from: "2020-01-01",
      },
      201,
    );
    const stc = await check(
      "/v1/students",
      "post",
      "/v1/students",
      { full_name: "E", birth_date: "2000-01-01", branch_id: br.id },
      201,
    );
    await call(
      base,
      "POST",
      "/v1/enrollments",
      { student_id: stc.id, class_id: cls2.id, start_date: "2020-01-01" },
      token,
    );
    const tp = `/v1/classes/${String(cls2.id)}/sessions`;
    await check("/v1/classes/{id}/sessions/{day}/confirm", "post", `${tp}/2026-01-05/confirm`, {}, 409); // chưa điểm danh
    await check(
      "/v1/classes/{id}/sessions/{day}/attendance",
      "post",
      `${tp}/2026-01-05/attendance`,
      { marks: [{ student_id: stc.id, status: "present" }] },
      200,
    );
    await check(
      "/v1/timesheet/pending",
      "get",
      "/v1/timesheet/pending?from=2026-01-01&to=2026-01-31",
      undefined,
      200,
    );
    await check("/v1/timesheet/pending", "get", "/v1/timesheet/pending?from=hom-nay", undefined, 422);
    await check("/v1/classes/{id}/sessions/{day}/confirm", "post", `${tp}/2026-01-05/confirm`, {}, 200);
    await check("/v1/timesheet", "get", "/v1/timesheet?from=2026-01-01&to=2026-01-31", undefined, 200);
    await check("/v1/timesheet", "get", "/v1/timesheet?from=2026-02-01&to=2026-01-01", undefined, 422);
    await check("/v1/classes/{id}/sessions/{day}/unconfirm", "post", `${tp}/2026-01-05/unconfirm`, {}, 200);
    await check("/v1/classes/{id}/sessions/{day}/unconfirm", "post", `${tp}/2026-01-05/unconfirm`, {}, 404);
    // lương (T-019): đơn giá → bản nháp → phụ cấp → khoá kỳ đã qua
    const rt = `/v1/teachers/${String(tch.id)}/rates`;
    await check("/v1/teachers/{id}/rates", "post", rt, { rate_vnd: 0, effective_from: "2020-01-01" }, 422);
    await check(
      "/v1/teachers/{id}/rates",
      "post",
      rt,
      { rate_vnd: 150000, effective_from: "2020-01-01" },
      201,
    );
    await check(
      "/v1/teachers/{id}/rates",
      "post",
      rt,
      { rate_vnd: 160000, effective_from: "2020-01-01" },
      200,
    ); // cùng ngày: sửa số tiền
    await check(
      "/v1/teachers/{id}/rates",
      "post",
      rt,
      { rate_vnd: 150000, effective_from: "2020-01-01" },
      200,
    );
    await check("/v1/teachers/{id}/rates", "get", rt, undefined, 200);
    await check("/v1/classes/{id}/sessions/{day}/confirm", "post", `${tp}/2026-01-05/confirm`, {}, 200);
    await check("/v1/payroll/{period}", "get", "/v1/payroll/2026-01", undefined, 200);
    await check("/v1/payroll/{period}", "get", "/v1/payroll/2026-13", undefined, 404);
    const adj = await check(
      "/v1/payroll/{period}/adjustments",
      "post",
      "/v1/payroll/2026-01/adjustments",
      { teacher_id: tch.id, kind: "allowance", label: "Xăng xe", amount_vnd: 20000 },
      201,
    );
    await check(
      "/v1/payroll/{period}/adjustments",
      "post",
      "/v1/payroll/2026-01/adjustments",
      { teacher_id: tch.id, kind: "bonus", label: "x", amount_vnd: 1 },
      422,
    );
    const draftPay = await check("/v1/payroll/{period}", "get", "/v1/payroll/2026-01", undefined, 200);
    expect((draftPay.items as { net_vnd: number }[])[0]?.net_vnd).toBe(170000);
    const rm = `/v1/payroll/2026-01/adjustments/${String(adj.id)}/remove`;
    await check("/v1/payroll/{period}/adjustments/{adjId}/remove", "post", rm, {}, 200);
    await check("/v1/payroll/{period}/adjustments/{adjId}/remove", "post", rm, {}, 404);
    // còn buổi đã điểm danh chưa xác nhận công → từ chối khoá; xác nhận hết rồi mới khoá được
    await check("/v1/payroll/{period}/lock", "post", "/v1/payroll/2026-01/lock", {}, 409);
    const left = (
      await call(base, "GET", "/v1/timesheet/pending?from=2026-01-01&to=2026-01-31", undefined, token)
    ).json.items as { class_id: string; session_date: string }[];
    expect(left.length).toBeGreaterThan(0);
    for (const x of left) {
      await check(
        "/v1/classes/{id}/sessions/{day}/confirm",
        "post",
        `/v1/classes/${x.class_id}/sessions/${x.session_date}/confirm`,
        { teacher_id: tch.id },
        200,
      );
    }
    await check("/v1/payroll/{period}/lock", "post", "/v1/payroll/2099-01/lock", {}, 409);
    await check("/v1/payroll/{period}/lock", "post", "/v1/payroll/2026-01/lock", {}, 200);
    await check("/v1/payroll/{period}/lock", "post", "/v1/payroll/2026-01/lock", {}, 200);
    await check(
      "/v1/payroll/{period}/adjustments",
      "post",
      "/v1/payroll/2026-01/adjustments",
      { teacher_id: tch.id, kind: "allowance", label: "muộn", amount_vnd: 1 },
      409,
    );
    await check("/v1/classes/{id}/sessions/{day}/unconfirm", "post", `${tp}/2026-01-05/unconfirm`, {}, 409); // kỳ đã khoá
    await check("/v1/teachers/{id}/rates", "post", rt, { rate_vnd: 1, effective_from: "2020-01-01" }, 409); // đã có kỳ khoá từ tháng đó
    await check("/v1/payroll/{period}", "get", "/v1/payroll/2026-01", undefined, 200);
    // tài khoản ngân hàng + cổng phụ huynh (T-020)
    await check(
      "/v1/bank-accounts",
      "post",
      "/v1/bank-accounts",
      { account_number: "123456", bank_bin: "970436" },
      201,
    );
    await check("/v1/bank-accounts", "post", "/v1/bank-accounts", { account_number: "123456" }, 409);
    await check("/v1/bank-accounts", "post", "/v1/bank-accounts", { account_number: "" }, 422);
    await check("/v1/bank-accounts", "get", "/v1/bank-accounts", undefined, 200);
    await check("/v1/parent/payments", "get", "/v1/parent/payments", undefined, 403); // quản lý không phải phụ huynh
    const pw = "mat-khau-phu-huynh-1";
    const pu = await check(
      "/v1/users",
      "post",
      "/v1/users",
      { email: "ph@example.test", password: pw, role: "parent" },
      201,
    );
    await check(
      "/v1/students/{id}/guardians",
      "post",
      `/v1/students/${String(st.id)}/guardians`,
      { user_id: pu.id },
      201,
    );
    const plogin = await call(base, "POST", "/v1/login", { email: "ph@example.test", password: pw });
    const pay = await call(base, "GET", "/v1/parent/payments", undefined, String(plogin.json.token));
    if (pay.status !== 200) problems.push(`GET /v1/parent/payments: ${pay.status} ≠ 200`);
    problems.push(
      ...conforms(
        schemaFor("/v1/parent/payments", "get", pay.status),
        pay.json,
        "GET /v1/parent/payments 200",
      ),
    );
    expect(problems).toEqual([]);
  });

  it("webhook SePay khớp schema đã khai", async () => {
    const t = await seedTenant(db, "w");
    await registerBankAccount(db, t.id, "777000111");
    const secret = "bi-mat-hop-dong-0123456789ab";
    const w = await serve(db, { sepaySecret: secret });
    try {
      const problems: string[] = [];
      const post = async (body: unknown, want: number, sign = true) => {
        const raw = JSON.stringify(body);
        const ts = Math.floor(Date.now() / 1000);
        const headers: Record<string, string> = { "x-sepay-timestamp": String(ts) };
        if (sign) headers["x-sepay-signature"] = signWebhook(secret, ts, raw);
        const res = await fetch(`${w.base}/v1/webhooks/sepay`, { method: "POST", headers, body: raw });
        const json = (await res.json()) as Record<string, unknown>;
        if (res.status !== want) problems.push(`webhook ${res.status} ≠ ${want}`);
        problems.push(
          ...conforms(schemaFor("/v1/webhooks/sepay", "post", res.status), json, `webhook ${res.status}`),
        );
      };
      const ok = {
        id: 4242,
        transactionDate: "2027-01-05 10:00:00",
        accountNumber: "777000111",
        content: "HP",
        transferType: "in",
        transferAmount: 1000,
      };
      await post(ok, 200);
      await post({ ...ok, transferAmount: 0 }, 400);
      await post({ ...ok, accountNumber: "khong-co" }, 200); // tài khoản lạ: vẫn 200 {success:true}, không ghi gì (§3)
      await post({ ...ok, accountNumber: undefined }, 400);
      await post(ok, 401, false);
      const tk = await loginAs(base, t);
      const call2 = async (method: string, path: string, spec: string, body: unknown, want: number) => {
        const r = await call(base, method, path, body, tk);
        if (r.status !== want) problems.push(`${method} ${path}: ${r.status} ≠ ${want}`);
        problems.push(
          ...conforms(
            schemaFor(spec, method.toLowerCase(), r.status),
            r.json,
            `${method} ${path} ${r.status}`,
          ),
        );
        return r.json;
      };
      const list = await call2("GET", "/v1/payment-exceptions", "/v1/payment-exceptions", undefined, 200);
      const ex = (list.items as { id: string }[])[0];
      await call2("GET", "/v1/payment-exceptions?status=zzz", "/v1/payment-exceptions", undefined, 422);
      await call2(
        "POST",
        "/v1/payment-exceptions/khong-co/assign",
        "/v1/payment-exceptions/{id}/assign",
        { invoice_id: "x" },
        404,
      );
      await call2(
        "POST",
        `/v1/payment-exceptions/${ex?.id}/resolve`,
        "/v1/payment-exceptions/{id}/resolve",
        { outcome: "ignored" },
        422,
      );
      await call2(
        "POST",
        `/v1/payment-exceptions/${ex?.id}/resolve`,
        "/v1/payment-exceptions/{id}/resolve",
        { outcome: "ignored", note: "thử" },
        200,
      );
      await call2(
        "POST",
        `/v1/payment-exceptions/${ex?.id}/resolve`,
        "/v1/payment-exceptions/{id}/resolve",
        { outcome: "ignored", note: "thử" },
        409,
      );
      const day = new Date().toISOString().slice(0, 10);
      await call2("GET", `/v1/reconciliation/${day}`, "/v1/reconciliation/{day}", undefined, 200);
      await call2("GET", "/v1/reconciliation/xyz", "/v1/reconciliation/{day}", undefined, 422);
      await call2("POST", "/v1/reconciliation/xyz/close", "/v1/reconciliation/{day}/close", undefined, 422);
      await call2(
        "POST",
        `/v1/reconciliation/${day}/close`,
        "/v1/reconciliation/{day}/close",
        undefined,
        200,
      );
      const row = {
        reference_code: "FT1",
        transaction_date: "2027-01-04 09:00:00",
        account_number: "777000111",
        amount_vnd: 5,
      };
      await call2(
        "POST",
        "/v1/bank-transactions/import",
        "/v1/bank-transactions/import",
        { items: [row] },
        200,
      );
      await call2("POST", "/v1/bank-transactions/import", "/v1/bank-transactions/import", { items: [] }, 422);
      expect(problems).toEqual([]);
    } finally {
      await w.close();
    }
  });

  it("đăng nhập quá tải (503 busy) khớp schema đã khai", async () => {
    const t = await seedTenant(db, "d");
    const small = await serve(db, { loginConcurrency: 1 });
    try {
      const busy = (await loginBurst(small.base, t, 4)).filter((r) => r.status === 503);
      expect(busy.length).toBeGreaterThan(0);
      for (const r of busy) {
        expect(conforms(schemaFor("/v1/login", "post", 503), r.json, "post login 503")).toEqual([]);
      }
    } finally {
      await small.close();
    }
  });
});
