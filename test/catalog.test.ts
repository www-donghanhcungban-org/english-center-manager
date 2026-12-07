// Danh mục (T-003): bảng đúng hình, cô lập theo tenant bằng RLS, khoá ngoại không bắc qua trung tâm, `down` chạy được.
import type { Kysely } from "kysely";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Db, withTenant } from "../src/db.ts";
import { migrate } from "../src/migrate.ts";
import { dropDatabase, freshDatabase, seedTenant, type Tenant } from "./helpers.ts";

const TABLES = [
  "branches",
  "courses",
  "teachers",
  "classes",
  "class_sessions",
  "students",
  "guardians",
  "student_guardians",
  "enrollments",
];

let db: Db;
let name: string;
let a: Tenant;
let b: Tenant;
let aBranch: string;
let aClass: string;
let aStudent: string;

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  a = await seedTenant(db, "a");
  b = await seedTenant(db, "b");
  await withTenant(db, a.id, async (tx) => {
    aBranch = (
      await tx.insertInto("branches").values({ name: "Cơ sở 1" }).returning("id").executeTakeFirstOrThrow()
    ).id;
    aClass = (
      await tx
        .insertInto("classes")
        .values({
          branch_id: aBranch,
          name: "IELTS 6.5",
          tuition_rule: JSON.stringify({ type: "monthly", amount_vnd: 1_500_000 }),
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    aStudent = (
      await tx
        .insertInto("students")
        .values({ branch_id: aBranch, full_name: "Nguyễn An", birth_date: "2012-03-04" })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
  });
});

afterAll(async () => {
  await dropDatabase(db, name);
});

describe("cô lập tenant", () => {
  it("trung tâm khác không thấy dòng nào ở mọi bảng danh mục", async () => {
    await withTenant(db, b.id, async (tx) => {
      for (const t of ["branches", "classes", "students", "courses", "teachers", "guardians"] as const) {
        expect(await tx.selectFrom(t).selectAll().execute(), t).toEqual([]);
      }
    });
  });

  it("không ghi được dòng mang tenant_id của trung tâm khác (WITH CHECK)", async () => {
    await expect(
      withTenant(db, b.id, (tx) =>
        tx.insertInto("branches").values({ tenant_id: a.id, name: "lách" }).execute(),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it("không có ngữ cảnh tenant thì đọc lỗi, không trả rỗng", async () => {
    await expect(
      db.transaction().execute(async (tx) => {
        await sql`SET LOCAL ROLE app_rw`.execute(tx);
        return tx.selectFrom("students").selectAll().execute();
      }),
    ).rejects.toThrow(/tenant_id/);
  });
});

describe("khoá ngoại ghép", () => {
  it("lớp không trỏ được tới cơ sở của trung tâm khác", async () => {
    await expect(
      withTenant(db, b.id, (tx) =>
        tx.insertInto("classes").values({ branch_id: aBranch, name: "x", tuition_rule: "{}" }).execute(),
      ),
    ).rejects.toThrow(/foreign key|violates/);
  });

  it("ghi danh không nối được học viên của A với lớp của B", async () => {
    await expect(
      withTenant(db, b.id, async (tx) => {
        const br = await tx
          .insertInto("branches")
          .values({ name: "B1" })
          .returning("id")
          .executeTakeFirstOrThrow();
        const cl = await tx
          .insertInto("classes")
          .values({ branch_id: br.id, name: "B-lớp", tuition_rule: "{}" })
          .returning("id")
          .executeTakeFirstOrThrow();
        await tx
          .insertInto("enrollments")
          .values({ student_id: aStudent, class_id: cl.id, start_date: "2026-01-01" })
          .execute();
      }),
    ).rejects.toThrow(/foreign key|violates/);
  });
});

describe("ràng buộc dữ liệu", () => {
  it("ghi danh: end_date < start_date bị từ chối", async () => {
    await expect(
      withTenant(db, a.id, (tx) =>
        tx
          .insertInto("enrollments")
          .values({
            student_id: aStudent,
            class_id: aClass,
            start_date: "2026-02-01",
            end_date: "2026-01-01",
          })
          .execute(),
      ),
    ).rejects.toThrow(/check/);
  });

  it("ghi danh trùng (học viên, lớp, ngày bắt đầu) bị từ chối", async () => {
    const v = { student_id: aStudent, class_id: aClass, start_date: "2026-03-01" };
    await withTenant(db, a.id, (tx) => tx.insertInto("enrollments").values(v).execute());
    await expect(
      withTenant(db, a.id, (tx) => tx.insertInto("enrollments").values(v).execute()),
    ).rejects.toThrow(/duplicate|unique/);
  });

  it("ngày giữ nguyên chuỗi YYYY-MM-DD, không lệch múi giờ", async () => {
    const s = await withTenant(db, a.id, (tx) =>
      tx.selectFrom("students").select("birth_date").where("id", "=", aStudent).executeTakeFirstOrThrow(),
    );
    expect(s.birth_date).toBe("2012-03-04");
  });

  it("tên toàn khoảng trắng bị từ chối", async () => {
    await expect(
      withTenant(db, a.id, (tx) => tx.insertInto("branches").values({ name: "   " }).execute()),
    ).rejects.toThrow(/check/);
  });

  it("quy tắc học phí phải là object JSON", async () => {
    await expect(
      withTenant(db, a.id, (tx) =>
        tx.insertInto("classes").values({ branch_id: aBranch, name: "x", tuition_rule: "[1]" }).execute(),
      ),
    ).rejects.toThrow(/check/);
  });

  it("một tài khoản chỉ gắn một phụ huynh", async () => {
    await withTenant(db, a.id, (tx) =>
      tx.insertInto("guardians").values({ full_name: "Nguyễn Bình", user_id: a.userId }).execute(),
    );
    await expect(
      withTenant(db, a.id, (tx) =>
        tx.insertInto("guardians").values({ full_name: "Trùng", user_id: a.userId }).execute(),
      ),
    ).rejects.toThrow(/duplicate|unique/);
  });

  it("liên kết học viên–phụ huynh duy nhất", async () => {
    const g = await withTenant(db, a.id, (tx) =>
      tx.insertInto("guardians").values({ full_name: "Mẹ An" }).returning("id").executeTakeFirstOrThrow(),
    );
    const link = { student_id: aStudent, guardian_id: g.id };
    await withTenant(db, a.id, (tx) => tx.insertInto("student_guardians").values(link).execute());
    await expect(
      withTenant(db, a.id, (tx) => tx.insertInto("student_guardians").values(link).execute()),
    ).rejects.toThrow(/duplicate|unique/);
  });

  it("buổi học: một ngày một lần cho mỗi lớp", async () => {
    const v = { class_id: aClass, session_date: "2026-04-01" };
    await withTenant(db, a.id, (tx) => tx.insertInto("class_sessions").values(v).execute());
    await expect(
      withTenant(db, a.id, (tx) => tx.insertInto("class_sessions").values(v).execute()),
    ).rejects.toThrow(/duplicate|unique/);
  });
});

describe("migration lùi", () => {
  it("down gỡ sạch 9 bảng rồi up dựng lại", async () => {
    const { db: d2, name: n2 } = await freshDatabase();
    try {
      const k = d2 as unknown as Kysely<unknown>;
      const count = async () =>
        (
          await sql<{ n: string }>`SELECT count(*)::text AS n FROM information_schema.tables
            WHERE table_schema = 'public' AND table_name = ANY(${TABLES})`.execute(d2)
        ).rows[0]?.n;
      expect(await count()).toBe("9");
      // Lùi từng bước tới hết 0006 (các migration sau nó lùi trước).
      const steps: string[] = [];
      // Vòng dừng khi bảng đã hết; giới hạn chỉ chặn vòng vô hạn (không phải số migration sau 0006).
      for (let i = 0; i < 50 && (await count()) !== "0"; i++) steps.push(...(await migrate(k, "down")));
      expect(steps.join()).toContain("0006_catalog");
      expect(await count()).toBe("0");
      await migrate(k, "up");
      expect(await count()).toBe("9");
    } finally {
      await dropDatabase(d2, n2);
    }
  });
});
