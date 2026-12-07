import { defineConfig } from "vitest/config";

// test/acceptance chạy riêng (vitest.acceptance.config.ts, khoá bằng xt.py acceptance).
// Mỗi file test tự tạo cơ sở dữ liệu riêng (test/helpers.ts) nên chạy song song an toàn; cần DATABASE_URL tới Postgres
// thật (vai trò được CREATE DATABASE). Thiếu biến → test đỏ, không bỏ qua (cổng rỗng là đỏ).
export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    exclude: ["test/acceptance/**", "node_modules/**"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
