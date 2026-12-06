// Đồng ý của người đại diện và mặc định riêng tư cho trẻ em (IND-EDU-001/002/008; Luật 91/2025/QH15 Đ.24).
// Quy tắc (đã chốt ở docs/autopilot/PLAN.md T-005):
//  - học viên < 16 tuổi (tính tại `day`): cần người đại diện đã liên kết thì mới kích hoạt (`activateStudent`);
//    cần bản đồng ý `extended_data` còn hiệu lực của một người đại diện đã liên kết thì mới lưu hồ sơ mở rộng (`saveExtendedProfile`);
//  - hồ sơ luôn riêng tư theo mặc định; công bố (`setPublished`) cần đồng ý `publish` của người đại diện (nếu < 16) **và** sự
//    đồng ý của chính trẻ khi ≥ 7 tuổi; dưới 7 tuổi không công bố được;
//  - thu hồi đồng ý có hiệu lực ngay cho lần ghi sau, và gỡ công bố nếu đồng ý `publish` bị thu hồi.
// Ngày hiệu lực do người gọi truyền vào (không đọc đồng hồ) để tái hiện được.
import type { Tx } from "./db.ts";

export const ADULT_AGE = 16;
export const PUBLISH_MIN_AGE = 7;

export class ConsentError extends Error {
  readonly code:
    | "consent_required"
    | "guardian_required"
    | "too_young_to_publish"
    | "child_assent_required"
    | "invalid_input";
  constructor(code: ConsentError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDay(day: string): [number, number, number] {
  const m = DAY_RE.exec(day);
  if (
    !m ||
    Number.isNaN(Date.parse(`${day}T00:00:00Z`)) ||
    new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) !== day
  ) {
    throw new ConsentError("invalid_input", "ngày phải dạng YYYY-MM-DD hợp lệ");
  }
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

// Tuổi tròn năm tại `day`: sinh ngày 29/2 coi như đủ tuổi vào 1/3 ở năm không nhuận (không non tuổi một ngày).
export function ageAt(birthDate: string, day: string): number {
  const [by, bm, bd] = parseDay(birthDate);
  const [y, m, d] = parseDay(day);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age -= 1;
  return age;
}

export const isMinor = (birthDate: string, day: string): boolean => ageAt(birthDate, day) < ADULT_AGE;

async function student(tx: Tx, studentId: string) {
  const s = await tx
    .selectFrom("students")
    .select(["id", "birth_date", "status"])
    .where("id", "=", studentId)
    .executeTakeFirst();
  if (!s) throw new ConsentError("invalid_input", "học viên không tồn tại");
  return s;
}

async function hasConsent(tx: Tx, studentId: string, purpose: "extended_data" | "publish"): Promise<boolean> {
  const row = await tx
    .selectFrom("consent_records")
    .select("id")
    .where("student_id", "=", studentId)
    .where("purpose", "=", purpose)
    .where("revoked_at", "is", null)
    .executeTakeFirst();
  return row !== undefined;
}

export async function activateStudent(tx: Tx, studentId: string, day: string): Promise<void> {
  const s = await student(tx, studentId);
  if (isMinor(s.birth_date, day)) {
    const link = await tx
      .selectFrom("student_guardians")
      .select("guardian_id")
      .where("student_id", "=", studentId)
      .executeTakeFirst();
    if (!link)
      throw new ConsentError(
        "guardian_required",
        "học viên dưới 16 tuổi cần người đại diện liên kết trước khi kích hoạt",
      );
  }
  await tx.updateTable("students").set({ status: "active" }).where("id", "=", studentId).execute();
}

export async function grantConsent(
  tx: Tx,
  input: { studentId: string; guardianId: string; purpose: "extended_data" | "publish"; recordedBy: string },
): Promise<string> {
  // Khoá ngoại ghép (student_id, guardian_id) → student_guardians: người không phải đại diện của học viên này không ghi được.
  const row = await tx
    .insertInto("consent_records")
    .values({
      student_id: input.studentId,
      guardian_id: input.guardianId,
      purpose: input.purpose,
      recorded_by: input.recordedBy,
    })
    .onConflict((oc) =>
      oc.columns(["student_id", "guardian_id", "purpose"]).where("revoked_at", "is", null).doNothing(),
    )
    .returning("id")
    .executeTakeFirst();
  if (row) return row.id;
  const existing = await tx
    .selectFrom("consent_records")
    .select("id")
    .where("student_id", "=", input.studentId)
    .where("guardian_id", "=", input.guardianId)
    .where("purpose", "=", input.purpose)
    .where("revoked_at", "is", null)
    .executeTakeFirstOrThrow();
  return existing.id;
}

export async function revokeConsent(tx: Tx, consentId: string): Promise<void> {
  const row = await tx
    .updateTable("consent_records")
    .set({ revoked_at: new Date() })
    .where("id", "=", consentId)
    .where("revoked_at", "is", null)
    .returning(["student_id", "purpose"])
    .executeTakeFirst();
  // Thu hồi đồng ý công bố → gỡ công bố ngay.
  if (row?.purpose === "publish" && !(await hasConsent(tx, row.student_id, "publish"))) {
    await tx
      .updateTable("student_profiles")
      .set({ published: false })
      .where("student_id", "=", row.student_id)
      .execute();
  }
}

export interface ExtendedProfile {
  contact_phone?: string | null;
  address?: string | null;
  notes?: string | null;
}

const PROFILE_KEYS = ["contact_phone", "address", "notes"] as const;

export async function saveExtendedProfile(
  tx: Tx,
  studentId: string,
  data: ExtendedProfile,
  day: string,
): Promise<void> {
  const s = await student(tx, studentId);
  const values: ExtendedProfile = {};
  for (const k of PROFILE_KEYS) if (data[k] !== undefined) values[k] = data[k];
  if (Object.keys(values).length === 0) throw new ConsentError("invalid_input", "không có trường nào để lưu");
  if (isMinor(s.birth_date, day) && !(await hasConsent(tx, studentId, "extended_data"))) {
    throw new ConsentError(
      "consent_required",
      "cần đồng ý của người đại diện trước khi lưu dữ liệu ngoài mức tối thiểu của học viên dưới 16 tuổi",
    );
  }
  await tx
    .insertInto("student_profiles")
    .values({ student_id: studentId, ...values })
    .onConflict((oc) => oc.column("student_id").doUpdateSet({ ...values, updated_at: new Date() }))
    .execute();
}

export async function setPublished(
  tx: Tx,
  studentId: string,
  published: boolean,
  childAssent: boolean,
  day: string,
): Promise<void> {
  const s = await student(tx, studentId);
  if (!published) {
    await tx
      .updateTable("student_profiles")
      .set({ published: false, published_child_assent: false })
      .where("student_id", "=", studentId)
      .execute();
    return;
  }
  const age = ageAt(s.birth_date, day);
  if (age < PUBLISH_MIN_AGE)
    throw new ConsentError(
      "too_young_to_publish",
      "học viên dưới 7 tuổi không được công bố thông tin riêng tư",
    );
  if (!childAssent)
    throw new ConsentError(
      "child_assent_required",
      "cần sự đồng ý của chính học viên (từ 7 tuổi) để công bố",
    );
  if (age < ADULT_AGE && !(await hasConsent(tx, studentId, "publish"))) {
    throw new ConsentError("consent_required", "cần đồng ý công bố của người đại diện");
  }
  const profile = await tx
    .selectFrom("student_profiles")
    .select("student_id")
    .where("student_id", "=", studentId)
    .executeTakeFirst();
  if (!profile) throw new ConsentError("invalid_input", "học viên chưa có hồ sơ mở rộng để công bố");
  await tx
    .updateTable("student_profiles")
    .set({ published: true, published_child_assent: true })
    .where("student_id", "=", studentId)
    .execute();
}
