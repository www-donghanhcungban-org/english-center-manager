// Job đối soát định kỳ (chạy bằng cron/worker sau nửa đêm giờ Việt Nam): với mỗi trung tâm, xếp lịch các ngày đã qua chưa khoá có giao dịch,
// quét khớp bù giao dịch kẹt `pending`, lưu bản tính của từng ngày (chưa khoá — khoá là việc của kế toán). Lũy đẳng: chạy lại không nhân đôi.
// Dùng: DATABASE_URL=… node scripts/reconcile.ts   — in một dòng JSON `{"tenants":n,"days":[…]}`.
import { createDb } from "../src/db.ts";
import { runReconciliationJobs, scheduleReconciliation } from "../src/reconciliation.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("thiếu DATABASE_URL");
  process.exit(2);
}
const db = createDb(url, 4);
try {
  const today = new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10);
  const tenants = await db.selectFrom("tenants").select("id").execute();
  const days: string[] = [];
  for (const t of tenants) {
    await scheduleReconciliation(db, t.id, today);
    days.push(...(await runReconciliationJobs(db, t.id, `reconcile-${process.pid}`)));
  }
  console.log(JSON.stringify({ tenants: tenants.length, days }));
} finally {
  await db.destroy();
}
