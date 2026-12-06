// Dựng một trung tâm + quản lý đầu tiên. Dùng: DATABASE_URL=… node scripts/bootstrap-tenant.ts --name <tên> --email <email> --password <≥ 20 ký tự>
// In đúng một dòng JSON `{"tenant_id","user_id"}` ra stdout; lỗi → thông báo ở stderr, thoát 1 (đầu vào sai) hoặc 2 (thiếu cấu hình).
import { parseArgs } from "node:util";
import { createDb } from "../src/db.ts";
import { BootstrapError, bootstrapTenant } from "../src/tenants.ts";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("thiếu DATABASE_URL");
  process.exit(2);
}
const { values } = parseArgs({
  options: { name: { type: "string" }, email: { type: "string" }, password: { type: "string" } },
  strict: true,
});
if (values.name === undefined || values.email === undefined || values.password === undefined) {
  console.error("cần đủ --name, --email, --password");
  process.exit(1);
}
const db = createDb(url, 2);
try {
  console.log(
    JSON.stringify(
      await bootstrapTenant(db, { name: values.name, email: values.email, password: values.password }),
    ),
  );
} catch (err) {
  if (err instanceof BootstrapError) {
    console.error(err.message);
    process.exitCode = 1;
  } else {
    throw err;
  }
} finally {
  await db.destroy();
}
