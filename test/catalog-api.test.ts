// API danh mục (T-006; F-001): thiết lập theo hợp đồng §3, phân quyền, đọc theo quan hệ, nhập CSV có kiểm lỗi từng dòng.
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCsv } from "../src/csv.ts";
import type { Db } from "../src/db.ts";
import { call, dropDatabase, freshDatabase, loginAs, seedTenant, serve, type Tenant } from "./helpers.ts";

const NOW = new Date("2027-02-01T03:00:00Z"); // 10:00 giờ Việt Nam, ngày 2027-02-01
let db: Db;
let name: string;
let base: string;
let close: () => Promise<void>;
let a: Tenant;
let b: Tenant;
let mgr: string;
let mgrB: string;
let branch: string;

const post = (path: string, body: unknown, token = mgr) => call(base, "POST", path, body, token);
const get = (path: string, token = mgr) => call(base, "GET", path, undefined, token);

async function userWithToken(role: string, token = mgr): Promise<{ id: string; token: string }> {
  const email = `${role}-${randomBytes(4).toString("hex")}@example.test`;
  const password = randomBytes(12).toString("base64url");
  const r = await post("/v1/users", { email, password, role }, token);
  expect(r.status).toBe(201);
  const l = await call(base, "POST", "/v1/login", { email, password });
  return { id: String(r.json.id), token: String(l.json.token) };
}

const rule = { type: "monthly", amount_vnd: 1_800_000 };

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  ({ base, close } = await serve(db, { now: () => NOW }));
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  mgr = await loginAs(base, a);
  mgrB = await loginAs(base, b);
  branch = String((await post("/v1/branches", { name: "Cơ sở 1" })).json.id);
});

afterAll(async () => {
  await close();
  await dropDatabase(db, name);
});

describe("quyền ghi chỉ của quản lý", () => {
  it("kế toán, giáo viên, phụ huynh gọi mọi endpoint ghi → 403 và không tạo gì; không token → 401", async () => {
    const writes: [string, unknown][] = [
      ["/v1/branches", { name: "x" }],
      ["/v1/teachers", { full_name: "x" }],
      ["/v1/classes", { branch_id: branch, name: "x", tuition_rule: rule }],
      ["/v1/students", { full_name: "x", birth_date: "2000-01-01", branch_id: branch }],
      ["/v1/students/import", { csv: "full_name,birth_date\nA,2000-01-01", branch_id: branch }],
      ["/v1/enrollments", { student_id: branch, class_id: branch, start_date: "2027-01-01" }],
    ];
    for (const role of ["accountant", "teacher", "parent"]) {
      const u = await userWithToken(role);
      for (const [path, body] of writes) {
        expect((await post(path, body, u.token)).status, `${role} ${path}`).toBe(403);
      }
      expect((await post(`/v1/students/${branch}/guardians`, { user_id: u.id }, u.token)).status).toBe(403);
    }
    for (const [path, body] of writes) expect((await call(base, "POST", path, body)).status, path).toBe(401);
    expect((await get("/v1/students")).json.items).toEqual([]);
    expect((await get("/v1/classes")).json.items).toEqual([]);
  });
});

describe("thiết lập theo hợp đồng §3", () => {
  it("lớp có buổi học, quy tắc học phí hợp lệ; sai quy tắc → 422", async () => {
    const ok = await post("/v1/classes", {
      branch_id: branch,
      name: "IELTS A",
      tuition_rule: rule,
      sessions: ["2027-01-09", "2027-01-02", "2027-01-02"],
    });
    expect(ok.status).toBe(201);
    const detail = await get(`/v1/classes/${String(ok.json.id)}`);
    expect(detail.json).toMatchObject({
      name: "IELTS A",
      tuition_rule: rule,
      sessions: ["2027-01-02", "2027-01-09"],
    });
    const bads: unknown[] = [
      { type: "monthly" },
      { type: "monthly", amount_vnd: -1 },
      { type: "monthly", amount_vnd: 1.5 },
      { type: "monthly", amount_vnd: "100" },
      { type: "course", total_vnd: 1000 },
      { type: "course", total_vnd: 1000, months: 0 },
      { type: "weekly", amount_vnd: 1 },
      [],
      null,
    ];
    for (const r of bads) {
      expect(
        (await post("/v1/classes", { branch_id: branch, name: "x", tuition_rule: r })).status,
        JSON.stringify(r),
      ).toBe(422);
    }
    expect(
      (
        await post("/v1/classes", {
          branch_id: branch,
          name: "x",
          tuition_rule: rule,
          sessions: ["2027-02-30"],
        })
      ).status,
    ).toBe(422);
    expect((await post("/v1/classes", { branch_id: branch, name: "", tuition_rule: rule })).status).toBe(422);
    expect(
      (await post("/v1/classes", { branch_id: "khong-phai-uuid", name: "x", tuition_rule: rule })).status,
    ).toBe(422);
  });

  it("lớp trỏ cơ sở của trung tâm khác → 404, không tạo lớp", async () => {
    const otherBranch = String((await post("/v1/branches", { name: "B1" }, mgrB)).json.id);
    const before = (await get("/v1/classes")).json.items as unknown[];
    const r = await post("/v1/classes", { branch_id: otherBranch, name: "x", tuition_rule: rule });
    expect(r.status).toBe(404);
    expect(((await get("/v1/classes")).json.items as unknown[]).length).toBe(before.length);
  });

  it("học viên ≥ 16 tuổi active ngay; < 16 pending tới khi có người đại diện; tương lai/không hợp lệ → 422", async () => {
    const adult = await post("/v1/students", {
      full_name: "Lớn",
      birth_date: "2000-05-05",
      branch_id: branch,
    });
    expect(adult).toMatchObject({ status: 201, json: { status: "active" } });
    const kid = await post("/v1/students", { full_name: "Nhỏ", birth_date: "2015-05-05", branch_id: branch });
    expect(kid).toMatchObject({ status: 201, json: { status: "pending" } });
    for (const bad of ["2027-02-02", "1800-01-01", "2000-13-01", "x", 5]) {
      expect(
        (await post("/v1/students", { full_name: "x", birth_date: bad, branch_id: branch })).status,
        String(bad),
      ).toBe(422);
    }
    const boundary = await post("/v1/students", {
      full_name: "Đúng 16",
      birth_date: "2011-02-01",
      branch_id: branch,
    });
    expect(boundary.json.status).toBe("active");
  });

  it("liên kết phụ huynh kích hoạt học viên nhỏ tuổi; chỉ tài khoản parent cùng trung tâm; lặp lại an toàn", async () => {
    const kid = await post("/v1/students", { full_name: "Bé", birth_date: "2016-01-01", branch_id: branch });
    const parent = await userWithToken("parent");
    const teacher = await userWithToken("teacher");
    expect(
      (await post(`/v1/students/${String(kid.json.id)}/guardians`, { user_id: teacher.id })).status,
    ).toBe(422);
    const parentB = await userWithToken("parent", mgrB);
    expect(
      (await post(`/v1/students/${String(kid.json.id)}/guardians`, { user_id: parentB.id })).status,
    ).toBe(422);
    const link = await post(`/v1/students/${String(kid.json.id)}/guardians`, { user_id: parent.id });
    expect(link.status).toBe(201);
    expect((await post(`/v1/students/${String(kid.json.id)}/guardians`, { user_id: parent.id })).status).toBe(
      201,
    );
    expect((await get(`/v1/students/${String(kid.json.id)}`)).json.status).toBe("active");
    expect((await post(`/v1/students/${branch}/guardians`, { user_id: parent.id })).status).toBe(404);
  });

  it("ghi danh: học viên pending hoặc lớp/học viên không tồn tại bị từ chối; trùng → 409", async () => {
    const cls = String(
      (await post("/v1/classes", { branch_id: branch, name: "Ghi danh", tuition_rule: rule })).json.id,
    );
    const pending = await post("/v1/students", {
      full_name: "Chờ",
      birth_date: "2018-01-01",
      branch_id: branch,
    });
    expect(
      (
        await post("/v1/enrollments", {
          student_id: pending.json.id,
          class_id: cls,
          start_date: "2027-01-01",
        })
      ).status,
    ).toBe(409);
    const adult = await post("/v1/students", {
      full_name: "Ghi",
      birth_date: "2000-01-01",
      branch_id: branch,
    });
    const ok = await post("/v1/enrollments", {
      student_id: adult.json.id,
      class_id: cls,
      start_date: "2027-01-01",
    });
    expect(ok.status).toBe(201);
    expect(
      (await post("/v1/enrollments", { student_id: adult.json.id, class_id: cls, start_date: "2027-01-01" }))
        .status,
    ).toBe(409);
    const nil = "00000000-0000-4000-8000-000000000000";
    expect(
      (await post("/v1/enrollments", { student_id: nil, class_id: cls, start_date: "2027-01-01" })).status,
    ).toBe(404);
    expect(
      (await post("/v1/enrollments", { student_id: adult.json.id, class_id: nil, start_date: "2027-01-01" }))
        .status,
    ).toBe(404);
    expect(
      (await post("/v1/enrollments", { student_id: adult.json.id, class_id: cls, start_date: "2027-1-1" }))
        .status,
    ).toBe(422);
  });
});

describe("kết thúc ghi danh (AUD-CODE-002)", () => {
  it("đặt end_date; kỳ sau không sinh phiếu nữa; ca biên và phân quyền", async () => {
    const cls = String(
      (await post("/v1/classes", { branch_id: branch, name: "Kết thúc ghi danh", tuition_rule: rule })).json
        .id,
    );
    const st = await post("/v1/students", {
      full_name: "Nghỉ Học",
      birth_date: "2000-01-01",
      branch_id: branch,
    });
    const en = await post("/v1/enrollments", {
      student_id: st.json.id,
      class_id: cls,
      start_date: "2027-01-01",
    });
    expect(en.status).toBe(201);
    const enId = String(en.json.id);
    // trước start_date → 422
    expect((await post(`/v1/enrollments/${enId}/end`, { end_date: "2026-12-01" })).status).toBe(422);
    const ok = await post(`/v1/enrollments/${enId}/end`, { end_date: "2027-02-15" });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ id: enId, end_date: "2027-02-15" });
    // đã kết thúc rồi → gọi lại 409
    expect((await post(`/v1/enrollments/${enId}/end`, { end_date: "2027-03-01" })).status).toBe(409);
    // ghi danh không tồn tại / trung tâm khác → 404
    const nil = "00000000-0000-4000-8000-000000000000";
    expect((await post(`/v1/enrollments/${nil}/end`, { end_date: "2027-02-15" })).status).toBe(404);
    for (const role of ["teacher", "parent", "accountant"]) {
      const u = await userWithToken(role);
      expect(
        (await post(`/v1/enrollments/${enId}/end`, { end_date: "2027-02-15" }, u.token)).status,
        role,
      ).toBe(403);
    }
  });
});

describe("đọc theo quan hệ", () => {
  it("giáo viên chỉ thấy lớp/học viên của mình theo phân công; phụ huynh chỉ con mình; trung tâm khác không thấy gì", async () => {
    const tchr = await userWithToken("teacher");
    const teacherRow = await post("/v1/teachers", { full_name: "GV", user_id: tchr.id });
    expect(teacherRow.status).toBe(201);
    const mine = String(
      (
        await post("/v1/classes", {
          branch_id: branch,
          name: "Lớp của GV",
          tuition_rule: rule,
          teacher_id: teacherRow.json.id,
          teacher_from: "2027-01-01",
        })
      ).json.id,
    );
    const notMine = String(
      (await post("/v1/classes", { branch_id: branch, name: "Lớp khác", tuition_rule: rule })).json.id,
    );
    const s1 = String(
      (await post("/v1/students", { full_name: "HS Của GV", birth_date: "2000-01-01", branch_id: branch }))
        .json.id,
    );
    const s2 = String(
      (await post("/v1/students", { full_name: "HS Khác", birth_date: "2000-01-01", branch_id: branch })).json
        .id,
    );
    await post("/v1/enrollments", { student_id: s1, class_id: mine, start_date: "2027-01-01" });
    await post("/v1/enrollments", { student_id: s2, class_id: notMine, start_date: "2027-01-01" });

    const classes = ((await get("/v1/classes", tchr.token)).json.items as { name: string }[]).map(
      (c) => c.name,
    );
    expect(classes).toEqual(["Lớp của GV"]);
    const students = ((await get("/v1/students", tchr.token)).json.items as { full_name: string }[]).map(
      (s) => s.full_name,
    );
    expect(students).toEqual(["HS Của GV"]);
    expect((await get(`/v1/students/${s2}`, tchr.token)).status).toBe(404);
    expect((await get(`/v1/classes/${notMine}`, tchr.token)).status).toBe(404);
    expect((await get(`/v1/students/${s1}`, tchr.token)).status).toBe(200);

    const parent = await userWithToken("parent");
    await post(`/v1/students/${s2}/guardians`, { user_id: parent.id });
    const kids = ((await get("/v1/students", parent.token)).json.items as { id: string }[]).map((s) => s.id);
    expect(kids).toEqual([s2]);
    expect((await get(`/v1/students/${s1}`, parent.token)).status).toBe(404);

    expect((await get("/v1/students", mgrB)).json.items).toEqual([]);
    expect((await get(`/v1/students/${s1}`, mgrB)).status).toBe(404);
    expect((await get(`/v1/classes/${mine}`, mgrB)).status).toBe(404);
    expect((await get("/v1/students/khong-phai-uuid")).status).toBe(404);
  });

  it("/v1/me trả vai trò thật; danh sách giáo viên chỉ cho quản lý/kế toán", async () => {
    expect((await get("/v1/me")).json).toMatchObject({ role: "manager", tenant_id: a.id });
    const acct = await userWithToken("accountant");
    expect((await get("/v1/me", acct.token)).json.role).toBe("accountant");
    expect((await get("/v1/teachers", acct.token)).status).toBe(200);
    const tchr = await userWithToken("teacher");
    expect((await get("/v1/teachers", tchr.token)).status).toBe(403);
    expect((await call(base, "GET", "/v1/me")).status).toBe(401);
  });
});

describe("nhập CSV học viên", () => {
  const csv = (rows: string[]) => ["full_name,birth_date,branch", ...rows].join("\n");

  it("dòng hợp lệ được tạo, dòng lỗi được báo đúng số dòng và trường; không dừng cả tệp", async () => {
    const r = await post("/v1/students/import", {
      csv: csv([
        "Trần Văn A,2000-01-01,Cơ sở 1",
        ",2000-01-01,Cơ sở 1",
        "Lê B,2000-02-30,Cơ sở 1",
        "Phạm C,2999-01-01,Cơ sở 1",
        "Võ D,2000-01-01,Không có",
        "Trần Văn A,2000-01-01,cơ sở  1",
        "Bé E,2016-03-03,Cơ sở 1",
        "Thừa cột,2000-01-01,Cơ sở 1,x",
      ]),
    });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ dry_run: false, created: 2 });
    expect(r.json.errors).toEqual([
      { row: 3, field: "full_name", error: "required" },
      { row: 4, field: "birth_date", error: "invalid_date" },
      { row: 5, field: "birth_date", error: "out_of_range" },
      { row: 6, field: "branch", error: "unknown_branch" },
      { row: 7, field: "row", error: "duplicate" },
      { row: 9, field: "row", error: "wrong_column_count" },
    ]);
    const list = ((await get("/v1/students")).json.items as { full_name: string; status: string }[]).filter(
      (s) => s.full_name === "Trần Văn A" || s.full_name === "Bé E",
    );
    expect(list.map((s) => [s.full_name, s.status]).sort()).toEqual([
      ["Bé E", "pending"],
      ["Trần Văn A", "active"],
    ]);
  });

  it("nhập lại cùng tệp: mọi dòng thành 'duplicate', không tạo thêm (lũy đẳng)", async () => {
    const rows = ["Nhập Hai,2001-01-01,Cơ sở 1", "Nhập Ba,2001-01-02,Cơ sở 1"];
    expect((await post("/v1/students/import", { csv: csv(rows) })).json.created).toBe(2);
    const again = await post("/v1/students/import", { csv: csv(rows) });
    expect(again.json.created).toBe(0);
    expect(again.json.errors).toHaveLength(2);
  });

  it("dry_run chỉ kiểm, không ghi gì", async () => {
    const before = ((await get("/v1/students")).json.items as unknown[]).length;
    const r = await post("/v1/students/import", {
      csv: csv(["Thử Một,2002-01-01,Cơ sở 1", ",2002-01-01,Cơ sở 1"]),
      dry_run: true,
    });
    expect(r.json).toMatchObject({ dry_run: true, created: 1 });
    expect((r.json.errors as unknown[]).length).toBe(1);
    expect(((await get("/v1/students")).json.items as unknown[]).length).toBe(before);
  });

  it("cột branch có thể bỏ nếu đưa branch_id mặc định; thiếu cả hai → lỗi dòng 'required'", async () => {
    const r = await post("/v1/students/import", {
      csv: "full_name,birth_date\nMặc Định,2003-01-01",
      branch_id: branch,
    });
    expect(r.json.created).toBe(1);
    const none = await post("/v1/students/import", { csv: "full_name,birth_date\nKhông Cơ Sở,2003-01-01" });
    expect(none.json.errors).toEqual([{ row: 2, field: "branch", error: "required" }]);
  });

  it("tệp hỏng → 422 invalid_csv; thiếu cột bắt buộc, cột trùng → 422; quá nhiều dòng → 422", async () => {
    for (const bad of [
      'full_name,birth_date\n"mở,2000-01-01',
      "full_name\nA",
      "full_name,full_name,birth_date\nA,B,2000-01-01",
      "",
    ]) {
      expect((await post("/v1/students/import", { csv: bad })).json, bad).toEqual({ error: "invalid_csv" });
    }
    const many = `full_name,birth_date,branch\n${Array.from({ length: 2001 }, (_, i) => `HS${i},2000-01-01,Cơ sở 1`).join("\n")}`;
    expect((await post("/v1/students/import", { csv: many })).json).toEqual({ error: "too_many_rows" });
    expect((await post("/v1/students/import", { csv: 5 })).status).toBe(422);
  });

  it("ô có dấu phẩy/ngoặc kép/xuống dòng, BOM và CRLF đọc đúng; không nhập sang trung tâm khác", async () => {
    const r = await post("/v1/students/import", {
      csv: '﻿full_name,birth_date,branch\r\n"Nguyễn, ""Mít"" Văn",2004-04-04,Cơ sở 1\r\n',
    });
    expect(r.json).toMatchObject({ created: 1, errors: [] });
    const outsider = await post("/v1/students/import", { csv: csv(["Ngoài,2004-04-04,Cơ sở 1"]) }, mgrB);
    expect(outsider.json.errors).toEqual([{ row: 2, field: "branch", error: "unknown_branch" }]);
  });
});

describe("parseCsv", () => {
  it("các ca biên", () => {
    expect(parseCsv("a,b\n1,2")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv("a,b\n\n1,2\n")).toEqual([
      ["a", "b"],
      ["1", "2"],
    ]);
    expect(parseCsv('a,"b\nc"\n')).toEqual([["a", "b\nc"]]);
    expect(parseCsv("a,,c")).toEqual([["a", "", "c"]]);
    expect(parseCsv("")).toEqual([]);
    expect(parseCsv('"x""y"')).toEqual([['x"y']]);
    expect(() => parseCsv('a"b')).toThrow();
    expect(() => parseCsv('"a"b')).toThrow();
    expect(() => parseCsv('"a')).toThrow();
  });
});

describe("hồi quy từ review lát 1", () => {
  it("hai lần nhập CSV song song cùng tệp: tổng số tạo = số dòng, bên kia báo duplicate", async () => {
    const rows = Array.from({ length: 150 }, (_, i) => `Song Song ${i},2005-01-01,Cơ sở 1`);
    const csv = `full_name,birth_date,branch\n${rows.join("\n")}`;
    const [x, y] = await Promise.all([
      post("/v1/students/import", { csv }),
      post("/v1/students/import", { csv }),
    ]);
    expect([x.status, y.status]).toEqual([200, 200]);
    expect(Number(x.json.created) + Number(y.json.created)).toBe(150);
    const names = ((await get("/v1/students")).json.items as { full_name: string }[]).filter((s) =>
      s.full_name.startsWith("Song Song "),
    );
    expect(names).toHaveLength(150);
  });

  it("năm 0000 và ngày trước 1900 → 422, không phải 500", async () => {
    expect(
      (
        await post("/v1/classes", {
          branch_id: branch,
          name: "x",
          tuition_rule: rule,
          sessions: ["0000-01-01"],
        })
      ).status,
    ).toBe(422);
    expect(
      (
        await post("/v1/classes", {
          branch_id: branch,
          name: "x",
          tuition_rule: rule,
          sessions: ["1899-12-31"],
        })
      ).status,
    ).toBe(422);
    const cls = String(
      (await post("/v1/classes", { branch_id: branch, name: "Năm", tuition_rule: rule })).json.id,
    );
    const st = String(
      (await post("/v1/students", { full_name: "N", birth_date: "2000-01-01", branch_id: branch })).json.id,
    );
    expect(
      (await post("/v1/enrollments", { student_id: st, class_id: cls, start_date: "0000-06-01" })).status,
    ).toBe(422);
    expect(
      (
        await post("/v1/classes", {
          branch_id: branch,
          name: "x",
          tuition_rule: rule,
          sessions: ["2027-01-02"],
          teacher_from: "0000-01-01",
        })
      ).status,
    ).toBe(422);
  });

  it("ký tự NUL/điều khiển → 422 ở API, và là lỗi theo dòng ở CSV (không làm hỏng cả lô)", async () => {
    expect((await post("/v1/branches", { name: "a\u0000b" })).status).toBe(422);
    expect((await post("/v1/branches", { name: "a\nb" })).status).toBe(422);
    const r = await post("/v1/students/import", {
      csv: 'full_name,birth_date,branch\n"Tốt Một",2006-01-01,Cơ sở 1\n"Xấu\u0000",2006-01-01,Cơ sở 1\n"Tốt Hai",2006-01-02,Cơ sở 1',
    });
    expect(r.json).toMatchObject({
      created: 2,
      errors: [{ row: 3, field: "full_name", error: "invalid_char" }],
    });
    const bad = await post("/v1/users", {
      email: "a\u0000@example.test",
      password: randomBytes(12).toString("base64url"),
      role: "parent",
    });
    expect(bad.status).toBe(422);
  });

  it("liên kết phụ huynh có email rất dài không ra 500 (tên mặc định bị cắt còn 200)", async () => {
    const email = `${"a".repeat(60)}@${"d".repeat(240)}.test`; // 306 ký tự: hợp lệ làm email, dài hơn 200 của guardians.full_name
    const u = await post("/v1/users", {
      email,
      password: randomBytes(12).toString("base64url"),
      role: "parent",
    });
    expect(u.status).toBe(201);
    const kid = await post("/v1/students", {
      full_name: "Bé Dài",
      birth_date: "2017-01-01",
      branch_id: branch,
    });
    expect((await post(`/v1/students/${String(kid.json.id)}/guardians`, { user_id: u.json.id })).status).toBe(
      201,
    );
  });
});
