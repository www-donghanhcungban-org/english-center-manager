// Đồng ý của người đại diện (T-005; IND-EDU-001/002/008): học viên < 16 không kích hoạt nếu thiếu người đại diện,
// không lưu hồ sơ mở rộng nếu thiếu đồng ý, hồ sơ mặc định riêng tư, công bố cần hai đồng ý.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  activateStudent,
  ageAt,
  ConsentError,
  grantConsent,
  isMinor,
  revokeConsent,
  saveExtendedProfile,
  setPublished,
} from "../src/consent.ts";
import { type Db, withTenant } from "../src/db.ts";
import { dropDatabase, freshDatabase, seedTenant, type Tenant } from "./helpers.ts";

const DAY = "2027-02-01";
let db: Db;
let name: string;
let t: Tenant;
let other: Tenant;
let branch: string;

beforeAll(async () => {
  ({ db, name } = await freshDatabase());
  t = await seedTenant(db, "a");
  other = await seedTenant(db, "b");
  branch = await withTenant(
    db,
    t.id,
    async (tx) =>
      (await tx.insertInto("branches").values({ name: "CS" }).returning("id").executeTakeFirstOrThrow()).id,
  );
});

afterAll(async () => {
  await dropDatabase(db, name);
});

const run = <T>(fn: Parameters<typeof withTenant<T>>[2]) => withTenant(db, t.id, fn);

async function newStudent(
  birth: string,
  withGuardian = false,
): Promise<{ id: string; guardianId: string | null }> {
  return run(async (tx) => {
    const s = await tx
      .insertInto("students")
      .values({ branch_id: branch, full_name: "HS", birth_date: birth })
      .returning(["id", "status"])
      .executeTakeFirstOrThrow();
    expect(s.status).toBe("pending"); // mặc định chưa kích hoạt
    let guardianId: string | null = null;
    if (withGuardian) {
      guardianId = (
        await tx.insertInto("guardians").values({ full_name: "PH" }).returning("id").executeTakeFirstOrThrow()
      ).id;
      await tx
        .insertInto("student_guardians")
        .values({ student_id: s.id, guardian_id: guardianId })
        .execute();
    }
    return { id: s.id, guardianId };
  });
}

const status = (id: string) =>
  run(
    async (tx) =>
      (await tx.selectFrom("students").select("status").where("id", "=", id).executeTakeFirstOrThrow())
        .status,
  );

const rejects = (p: Promise<unknown>, code: ConsentError["code"]) =>
  expect(p).rejects.toMatchObject({ name: "Error", code });

describe("tuổi", () => {
  it("ageAt tính tròn năm, đúng ở biên sinh nhật", () => {
    expect(ageAt("2011-02-01", "2027-02-01")).toBe(16);
    expect(ageAt("2011-02-02", "2027-02-01")).toBe(15);
    expect(ageAt("2011-02-01", "2027-01-31")).toBe(15);
    expect(isMinor("2011-02-01", "2027-02-01")).toBe(false);
    expect(isMinor("2011-02-02", "2027-02-01")).toBe(true);
  });
  it("sinh 29/2: đủ tuổi vào 1/3 ở năm không nhuận, chưa đủ vào 28/2", () => {
    expect(ageAt("2012-02-29", "2027-02-28")).toBe(14);
    expect(ageAt("2012-02-29", "2027-03-01")).toBe(15);
  });
  it("ngày sai định dạng hoặc không có thật bị từ chối", () => {
    for (const bad of ["", "2027-2-1", "2027-02-30", "2027-13-01", "abc"]) {
      expect(() => ageAt(bad, DAY), bad).toThrow(ConsentError);
      expect(() => ageAt("2012-01-01", bad), bad).toThrow(ConsentError);
    }
  });
});

describe("kích hoạt học viên (IND-EDU-001)", () => {
  it("< 16 tuổi không có người đại diện → không kích hoạt, vẫn pending", async () => {
    const s = await newStudent("2015-05-05");
    await rejects(
      run((tx) => activateStudent(tx, s.id, DAY)),
      "guardian_required",
    );
    expect(await status(s.id)).toBe("pending");
  });
  it("< 16 tuổi có người đại diện → kích hoạt được", async () => {
    const s = await newStudent("2015-05-05", true);
    await run((tx) => activateStudent(tx, s.id, DAY));
    expect(await status(s.id)).toBe("active");
  });
  it("đúng 16 tuổi tại ngày xét thì không cần người đại diện", async () => {
    const s = await newStudent("2011-02-01");
    await run((tx) => activateStudent(tx, s.id, DAY));
    expect(await status(s.id)).toBe("active");
  });
  it("còn một ngày nữa mới đủ 16 thì vẫn cần người đại diện", async () => {
    const s = await newStudent("2011-02-02");
    await rejects(
      run((tx) => activateStudent(tx, s.id, DAY)),
      "guardian_required",
    );
  });
  it("học viên không tồn tại hoặc của trung tâm khác → invalid_input", async () => {
    const s = await newStudent("2015-05-05", true);
    await rejects(
      withTenant(db, other.id, (tx) => activateStudent(tx, s.id, DAY)),
      "invalid_input",
    );
  });
});

describe("hồ sơ mở rộng cần đồng ý khi < 16 (IND-EDU-001, IND-EDU-008)", () => {
  it("chưa có đồng ý → từ chối và không lưu gì", async () => {
    const s = await newStudent("2015-05-05", true);
    await rejects(
      run((tx) => saveExtendedProfile(tx, s.id, { contact_phone: "0901234567" }, DAY)),
      "consent_required",
    );
    expect(
      await run((tx) =>
        tx.selectFrom("student_profiles").selectAll().where("student_id", "=", s.id).execute(),
      ),
    ).toEqual([]);
  });
  it("có đồng ý của người đại diện → lưu được, ghi đè lần sau", async () => {
    const s = await newStudent("2015-05-05", true);
    await run((tx) =>
      grantConsent(tx, {
        studentId: s.id,
        guardianId: s.guardianId as string,
        purpose: "extended_data",
        recordedBy: t.userId,
      }),
    );
    await run((tx) => saveExtendedProfile(tx, s.id, { contact_phone: "0901234567", address: "1 A" }, DAY));
    await run((tx) => saveExtendedProfile(tx, s.id, { address: "2 B" }, DAY));
    const p = await run((tx) =>
      tx.selectFrom("student_profiles").selectAll().where("student_id", "=", s.id).executeTakeFirstOrThrow(),
    );
    expect(p).toMatchObject({ contact_phone: "0901234567", address: "2 B", published: false });
  });
  it("thu hồi đồng ý → lần ghi sau bị từ chối", async () => {
    const s = await newStudent("2015-05-05", true);
    const id = await run((tx) =>
      grantConsent(tx, {
        studentId: s.id,
        guardianId: s.guardianId as string,
        purpose: "extended_data",
        recordedBy: t.userId,
      }),
    );
    await run((tx) => saveExtendedProfile(tx, s.id, { notes: "ok" }, DAY));
    await run((tx) => revokeConsent(tx, id));
    await rejects(
      run((tx) => saveExtendedProfile(tx, s.id, { notes: "sau thu hồi" }, DAY)),
      "consent_required",
    );
  });
  it("đồng ý cho mục đích khác (publish) không thay cho extended_data", async () => {
    const s = await newStudent("2015-05-05", true);
    await run((tx) =>
      grantConsent(tx, {
        studentId: s.id,
        guardianId: s.guardianId as string,
        purpose: "publish",
        recordedBy: t.userId,
      }),
    );
    await rejects(
      run((tx) => saveExtendedProfile(tx, s.id, { notes: "x" }, DAY)),
      "consent_required",
    );
  });
  it("người lớn (≥ 16) lưu được không cần đồng ý; không có trường nào → invalid_input", async () => {
    const s = await newStudent("2000-01-01");
    await run((tx) => saveExtendedProfile(tx, s.id, { contact_phone: "0901234567" }, DAY));
    await rejects(
      run((tx) => saveExtendedProfile(tx, s.id, {}, DAY)),
      "invalid_input",
    );
  });
  it("đồng ý của người không phải đại diện của học viên này không ghi được (khoá ngoại ghép)", async () => {
    const s = await newStudent("2015-05-05", true);
    const stranger = await newStudent("2015-05-05", true);
    await expect(
      run((tx) =>
        grantConsent(tx, {
          studentId: s.id,
          guardianId: stranger.guardianId as string,
          purpose: "extended_data",
          recordedBy: t.userId,
        }),
      ),
    ).rejects.toThrow(/foreign key|violates/);
  });
  it("cấp đồng ý hai lần cùng mục đích là lũy đẳng: một bản đang hiệu lực", async () => {
    const s = await newStudent("2015-05-05", true);
    const g = {
      studentId: s.id,
      guardianId: s.guardianId as string,
      purpose: "extended_data" as const,
      recordedBy: t.userId,
    };
    const a = await run((tx) => grantConsent(tx, g));
    const b = await run((tx) => grantConsent(tx, g));
    expect(b).toBe(a);
    const rows = await run((tx) =>
      tx.selectFrom("consent_records").select("id").where("student_id", "=", s.id).execute(),
    );
    expect(rows).toHaveLength(1);
  });
});

describe("mặc định riêng tư và công bố cần hai đồng ý (IND-EDU-002)", () => {
  async function withProfile(birth: string) {
    const s = await newStudent(birth, true);
    await run((tx) =>
      grantConsent(tx, {
        studentId: s.id,
        guardianId: s.guardianId as string,
        purpose: "extended_data",
        recordedBy: t.userId,
      }),
    );
    await run((tx) => saveExtendedProfile(tx, s.id, { notes: "x" }, DAY));
    return s;
  }
  const published = (id: string) =>
    run(
      async (tx) =>
        (
          await tx
            .selectFrom("student_profiles")
            .select("published")
            .where("student_id", "=", id)
            .executeTakeFirstOrThrow()
        ).published,
    );

  it("hồ sơ mới mặc định không công bố", async () => {
    const s = await withProfile("2015-05-05");
    expect(await published(s.id)).toBe(false);
  });
  it("dưới 7 tuổi: không công bố được dù có đồng ý", async () => {
    const s = await withProfile("2023-01-01");
    await run((tx) =>
      grantConsent(tx, {
        studentId: s.id,
        guardianId: s.guardianId as string,
        purpose: "publish",
        recordedBy: t.userId,
      }),
    );
    await rejects(
      run((tx) => setPublished(tx, s.id, true, true, DAY)),
      "too_young_to_publish",
    );
    expect(await published(s.id)).toBe(false);
  });
  it("đúng 7 tuổi tại ngày xét thì đủ điều kiện về tuổi (vẫn cần hai đồng ý)", async () => {
    const s = await withProfile("2020-02-01");
    await rejects(
      run((tx) => setPublished(tx, s.id, true, true, DAY)),
      "consent_required",
    );
  });
  it("thiếu sự đồng ý của trẻ → từ chối dù người đại diện đã đồng ý", async () => {
    const s = await withProfile("2015-05-05");
    await run((tx) =>
      grantConsent(tx, {
        studentId: s.id,
        guardianId: s.guardianId as string,
        purpose: "publish",
        recordedBy: t.userId,
      }),
    );
    await rejects(
      run((tx) => setPublished(tx, s.id, true, false, DAY)),
      "child_assent_required",
    );
    expect(await published(s.id)).toBe(false);
  });
  it("thiếu đồng ý của người đại diện → từ chối dù trẻ đã đồng ý", async () => {
    const s = await withProfile("2015-05-05");
    await rejects(
      run((tx) => setPublished(tx, s.id, true, true, DAY)),
      "consent_required",
    );
  });
  it("đủ hai đồng ý → công bố được; thu hồi đồng ý publish gỡ công bố ngay", async () => {
    const s = await withProfile("2015-05-05");
    const c = await run((tx) =>
      grantConsent(tx, {
        studentId: s.id,
        guardianId: s.guardianId as string,
        purpose: "publish",
        recordedBy: t.userId,
      }),
    );
    await run((tx) => setPublished(tx, s.id, true, true, DAY));
    expect(await published(s.id)).toBe(true);
    await run((tx) => revokeConsent(tx, c));
    expect(await published(s.id)).toBe(false);
  });
  it("người lớn: chỉ cần sự đồng ý của chính mình", async () => {
    const s = await newStudent("2000-01-01");
    await run((tx) => saveExtendedProfile(tx, s.id, { notes: "x" }, DAY));
    await rejects(
      run((tx) => setPublished(tx, s.id, true, false, DAY)),
      "child_assent_required",
    );
    await run((tx) => setPublished(tx, s.id, true, true, DAY));
    expect(await published(s.id)).toBe(true);
  });
  it("CSDL chặn published=true mà thiếu published_child_assent (hàng rào thứ hai)", async () => {
    const s = await newStudent("2000-01-01");
    await expect(
      run((tx) =>
        tx
          .insertInto("student_profiles")
          .values({ student_id: s.id, published: true, published_child_assent: false })
          .execute(),
      ),
    ).rejects.toThrow(/check/);
  });
  it("hồ sơ chưa tồn tại thì không công bố được", async () => {
    const s = await newStudent("2000-01-01");
    await rejects(
      run((tx) => setPublished(tx, s.id, true, true, DAY)),
      "invalid_input",
    );
  });
});

describe("schema trẻ em tối thiểu (IND-EDU-008)", () => {
  it("không có cột giấy tờ, sinh trắc hay định vị ở students/student_profiles", async () => {
    const cols = await db
      .selectFrom("information_schema.columns" as never)
      .select(["table_name", "column_name"] as never)
      .where("table_name" as never, "in", ["students", "student_profiles"] as never)
      .execute();
    const names = (cols as unknown as { column_name: string }[]).map((c) => c.column_name).join(" ");
    expect(names).not.toMatch(
      /id_card|cccd|passport|biometric|fingerprint|face|photo|latitude|longitude|geo|location/i,
    );
  });
});
