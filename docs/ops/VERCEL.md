# Chạy thử trên Vercel (chỉ dữ liệu giả)

Vercel lấy `src/server.ts` làm entrypoint; file này có `export default` là hàm `(req, res)` dành cho serverless. Đây **không** phải đích triển khai thật (ADR-0001: container Node + PostgreSQL); chỉ để xem thử giao diện/API với dữ liệu giả.

## Biến môi trường (Project → Settings → Environment Variables)
| Biến | Bắt buộc | Ghi chú |
|---|---|---|
| `DATABASE_URL` | có | PostgreSQL ngoài (Neon/Supabase…), nên dùng chuỗi qua bộ gộp kết nối (pooler), có `sslmode=require`. Thiếu → mọi đường dẫn trả `503 database_not_configured` |
| `DB_POOL_MAX` | không | Mặc định 3 kết nối mỗi instance |
| `SEPAY_WEBHOOK_SECRET` | không | Không có → webhook SePay trả 503; **không nối SePay thật** (điểm dừng, AGENTS.md §6) |

## Chuẩn bị CSDL (một lần, chạy trên máy bạn, không chạy trên Vercel)
1. `DATABASE_URL=<chuỗi> pnpm migrate`
2. Tạo tenant + tài khoản quản lý đầu tiên: `scripts/bootstrap-tenant.ts` (xem đầu file) hoặc nạp dữ liệu giả `ops/dev/seed.mjs`.

## Kiểm
- `GET /healthz` → `200 {"status":"ok"}`; `GET /` → giao diện đăng nhập.
- Không có tiến trình nền (outbox, worker) trên Vercel; việc cần worker chưa chạy ở đây.
- Test: `test/vercel-handler.test.ts`.
