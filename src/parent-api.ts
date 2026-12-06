// Cổng phụ huynh (F-011): các khoản còn phải đóng của con mình kèm hướng dẫn chuyển khoản và mã VietQR điền sẵn số tiền + nội dung
// (mã thanh toán của phiếu — chính là thứ bộ khớp tự gạch nợ sẽ tìm, SPEC S-001). Chỉ vai `parent`, chỉ con của mình (src/authz.ts).
import { requireRole, visibleStudents } from "./authz.ts";
import { type BankAccount, listBankAccounts } from "./bank-accounts-api.ts";
import { withTenant } from "./db.ts";
import type { AuthedHandler } from "./http.ts";
import { creditedTo } from "./invoicing.ts";
import { balance } from "./ledger.ts";
import { type QrImage, vietQr } from "./vietqr.ts";

function qrFor(bank: BankAccount | undefined, amountVnd: number, code: string): QrImage | null {
  if (!bank?.bank_bin || !/^\d{1,19}$/.test(bank.account_number)) return null;
  try {
    return vietQr({ bankBin: bank.bank_bin, accountNumber: bank.account_number, amountVnd, content: code });
  } catch {
    return null; // dữ liệu không dựng được QR (số tiền quá lớn…): vẫn hiện hướng dẫn bằng chữ
  }
}

const getPayments: AuthedHandler = async ({ db, today }, _req, who) => {
  requireRole(who, "parent");
  const banks = await listBankAccounts(db, who.tenantId);
  const bank = banks[0]; // GĐ1: một tài khoản nhận tiền chính (cũ nhất); thêm tài khoản phụ không đổi mã QR đã phát
  const children = await withTenant(db, who.tenantId, async (tx) => {
    const kids = await visibleStudents(tx, who, today())
      .select(["students.id", "students.full_name"])
      .orderBy("students.full_name")
      .orderBy("students.id")
      .execute();
    const out = [];
    for (const k of kids) {
      const invoices = await tx
        .selectFrom("invoices")
        .select(["id", "period", "amount_vnd", "payment_code"])
        .where("student_id", "=", k.id)
        .where("status", "=", "unpaid")
        .orderBy("period")
        .orderBy("id")
        .execute();
      out.push({
        student_id: k.id,
        full_name: k.full_name,
        balance_vnd: await balance(tx, k.id),
        invoices: await Promise.all(
          invoices.map(async (i) => {
            // Phiếu đã gán tay một phần vẫn `unpaid`: QR và "còn phải đóng" dùng số còn lại, khớp với bộ khớp tự động.
            const outstanding = i.amount_vnd - (await creditedTo(tx, i.id));
            return { ...i, outstanding_vnd: outstanding, qr: qrFor(bank, outstanding, i.payment_code) };
          }),
        ),
      });
    }
    return out;
  });
  return [
    200,
    {
      bank: bank
        ? { account_number: bank.account_number, gateway: bank.gateway, bank_bin: bank.bank_bin }
        : null,
      children,
    },
  ];
};

export function parentRoute(method: string, path: string): [AuthedHandler, string] | null {
  return method === "GET" && path === "/v1/parent/payments" ? [getPayments, ""] : null;
}
