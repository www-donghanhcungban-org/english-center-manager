import { defineConfig } from "vitest/config";

// Bộ nghiệm thu độc lập (T-002): chỉ test/acceptance, chạy qua HTTP như hợp đồng docs/api/API-CONTRACT-thu-hoc-phi.md.
// Tách khỏi `pnpm test` để cổng thường không đỏ khi tính năng chưa có; chạy riêng bằng `acceptance` ở xt.yaml
// (JUnit có thuộc tính file để `xt.py acceptance` quy từng ca về file).
export default defineConfig({
  test: {
    include: ["test/acceptance/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    reporters: ["default", ["junit", { outputFile: "reports/junit.xml", addFileAttribute: true }]],
  },
});
