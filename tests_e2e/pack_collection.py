"""Luồng thu học phí trên trình duyệt thật (T-016): A = thu tự động, B = lệch → gán tay, kèm axe ở màn kế toán.

Chạy được với bất kỳ bản đang phục vụ (preview Docker, hoặc server cục bộ) — tiền đề: trung tâm của tài khoản quản lý đã khai
số tài khoản ngân hàng `account_number` và server biết `secret` (SEPAY_WEBHOOK_SECRET). Không chạm SePay/ngân hàng thật: webhook
được ký bằng bí mật của chính bản dev. Dữ liệu mỗi lần chạy mang hậu tố riêng nên chạy lại được trên cùng cơ sở dữ liệu.

  python3 tests_e2e/pack_collection.py --origin http://127.0.0.1:3112 --email … --password … --secret … --account 0011223344
"""

from __future__ import annotations

import argparse
import hashlib
import hmac
import json
import os
import secrets
import sys
import time
import urllib.error
import urllib.request
from collections.abc import Callable
from datetime import datetime, timedelta, timezone
from pathlib import Path

from playwright.sync_api import Browser, BrowserContext, Page, expect, sync_playwright

AXE_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"]
AXE_FILE = Path(__file__).with_name("vendor") / "axe" / "axe.min.js"
ACCOUNTANT_VIEWS = ["invoices", "receivables", "exceptions", "reconcile"]
VN = timezone(timedelta(hours=7))


class CollectionFailure(AssertionError):
    pass


def require(condition: bool, reason: str) -> None:
    if not condition:
        raise CollectionFailure(reason)


class Api:
    """Gọi API bằng urllib: dữ liệu dựng sẵn và webhook không đi qua trình duyệt (trình duyệt chỉ làm phần của người dùng)."""

    def __init__(self, origin: str):
        require(origin.startswith("http://127.0.0.1:") or origin.startswith("http://localhost:"), "chỉ chạy với bản dev cục bộ")
        self.origin = origin

    def call(self, method: str, path: str, body: object | None = None, token: str | None = None, headers: dict | None = None, raw: bytes | None = None) -> tuple[int, dict]:
        data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
        req = urllib.request.Request(self.origin + path, data=data, method=method)
        if data is not None:
            req.add_header("content-type", "application/json")
        if token:
            req.add_header("authorization", f"Bearer {token}")
        for k, v in (headers or {}).items():
            req.add_header(k, v)
        try:
            with urllib.request.urlopen(req, timeout=15) as r:
                return r.status, json.loads(r.read() or b"{}")
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read() or b"{}")

    def must(self, expected: int, method: str, path: str, body: object | None = None, token: str | None = None) -> dict:
        status, out = self.call(method, path, body, token)
        require(status == expected, f"{method} {path}: HTTP {status}, chờ {expected}: {out}")
        return out

    def login(self, email: str, password: str) -> str:
        return str(self.must(200, "POST", "/v1/login", {"email": email, "password": password})["token"])

    def bank_transfer(self, secret: str, account: str, amount: int, content: str) -> None:
        """Gửi đúng một webhook giao dịch tiền vào theo định dạng tài liệu SePay, ký HMAC."""
        tx_id = int(time.time() * 1000) * 1000 + secrets.randbelow(1000)
        now = datetime.now(VN).strftime("%Y-%m-%d %H:%M:%S")
        raw = json.dumps(
            {
                "id": tx_id,
                "gateway": "Vietcombank",
                "transactionDate": now,
                "accountNumber": account,
                "code": None,
                "content": content,
                "transferType": "in",
                "transferAmount": amount,
                "accumulated": 0,
                "subAccount": None,
                "referenceCode": f"E2E{tx_id}",
                "description": f"BankAPINotify {content}",
            }
        ).encode()
        ts = str(int(time.time()))
        mac = hmac.new(secret.encode(), ts.encode() + b"." + raw, hashlib.sha256).hexdigest()
        status, out = self.call("POST", "/v1/webhooks/sepay", raw=raw, headers={"x-sepay-timestamp": ts, "x-sepay-signature": f"sha256={mac}"})
        require(status == 200 and out.get("success") is True, f"webhook bị từ chối: HTTP {status} {out}")


def login_ui(page: Page, origin: str, email: str, password: str) -> None:
    page.goto(origin + "/")
    page.locator("#email").fill(email)
    page.locator("#password").fill(password)
    with page.expect_response(lambda r: r.url == origin + "/v1/login" and r.request.method == "POST") as done:
        page.locator("#login-form").get_by_role("button", name="Đăng nhập").click()
    require(done.value.status == 200, "kế toán không đăng nhập được")
    expect(page.locator("#menu")).to_be_visible()


def open_view(page: Page, view: str) -> None:
    page.locator(f'#menu button[data-view="{view}"]').click()
    page.wait_for_function("() => !document.querySelector('#view')?.textContent.includes('Đang tải')")


def row(page: Page, text: str):
    return page.locator("table tbody tr", has_text=text)


def axe_check(page: Page, axe_source: str, label: str) -> int:
    page.evaluate(axe_source)  # evaluate đi qua CDP nên không vướng CSP `script-src 'self'` của ứng dụng
    result = page.evaluate(
        """async tags => {
            const r = await axe.run(document, {runOnly: {type: 'tag', values: tags}});
            return {passes: r.passes.length, violations: r.violations.map(v => `${v.id} (${v.nodes.length}): ${v.nodes[0].target.join(' ')}`)};
        }""",
        AXE_TAGS,
    )
    require(result["passes"] > 0, f"{label}: axe không báo luật nào đạt (chưa đo)")
    require(not result["violations"], f"{label}: axe — {'; '.join(result['violations'])}")
    overflow = page.evaluate("() => document.documentElement.scrollWidth > document.documentElement.clientWidth")
    require(not overflow, f"{label}: tràn ngang")
    return result["passes"]


def collection_flows(
    browser: Browser,
    origin: str,
    new_context: Callable[[Browser], BrowserContext],
    manager: dict[str, str],
    secret: str,
    account: str,
    axe_source: str,
) -> list[str]:
    """Trả danh sách bước đã kiểm; ném CollectionFailure ở bước đầu tiên sai."""
    api = Api(origin)
    tag = secrets.token_hex(4)
    token = api.login(manager["email"], manager["password"])
    accountant = {"email": f"ketoan-{tag}@example.test", "password": secrets.token_urlsafe(18)}
    api.must(201, "POST", "/v1/users", {**accountant, "role": "accountant"}, token)

    # Dữ liệu dựng sẵn bằng API (người dùng đã có ở các bản kiểm trước): cơ sở, lớp 1.800.000đ/tháng, hai học viên đang học.
    branch = api.must(201, "POST", "/v1/branches", {"name": f"CS {tag}"}, token)["id"]
    cls = api.must(201, "POST", "/v1/classes", {"branch_id": branch, "name": f"IELTS {tag}", "tuition_rule": {"type": "monthly", "amount_vnd": 1_800_000}}, token)["id"]
    names, students = [f"Nguyễn An {tag}", f"Trần Bình {tag}"], []
    for name in names:
        sid = api.must(201, "POST", "/v1/students", {"full_name": name, "birth_date": "2000-01-01", "branch_id": branch}, token)["id"]
        api.must(201, "POST", "/v1/enrollments", {"student_id": sid, "class_id": cls, "start_date": "2020-01-01"}, token)
        students.append(sid)
    period = datetime.now(VN).strftime("%Y-%m")
    api.must(200, "POST", "/v1/invoices/generate", {"period": period, "class_id": cls}, token)
    invoices = {i["student_id"]: i for i in api.must(200, "GET", f"/v1/invoices?period={period}&status=unpaid", token=token)["items"]}
    inv_a, inv_b = invoices[students[0]], invoices[students[1]]
    done: list[str] = ["setup"]

    # --- Luồng A: phụ huynh chuyển khoản đúng mã + đúng số tiền → tự gạch, kế toán không phải làm gì.
    with new_context(browser) as ctx:
        page = ctx.new_page()
        login_ui(page, origin, accountant["email"], accountant["password"])
        open_view(page, "invoices")
        expect(row(page, names[0])).to_contain_text("Chưa thu")
        api.bank_transfer(secret, account, 1_800_000, f"{inv_a['payment_code']} hoc phi {tag}")
        open_view(page, "invoices")  # nạp lại danh sách: phiếu đã được gạch, không cần thao tác tay
        expect(row(page, names[0])).to_contain_text("Đã thu")
        expect(row(page, names[1])).to_contain_text("Chưa thu")
    done.append("A: chuyển khoản đúng → phiếu tự đã thu")

    # --- Luồng B: chuyển khoản không có mã → mục lệch → kế toán gán tay vào phiếu của em Bình.
    api.bank_transfer(secret, account, 1_800_000, f"e2e {tag} chuyen hoc phi cho con")
    with new_context(browser) as ctx:
        page = ctx.new_page()
        login_ui(page, origin, accountant["email"], accountant["password"])
        open_view(page, "exceptions")
        found = row(page, f"e2e {tag}")
        expect(found).to_contain_text("Không có mã")
        found.get_by_role("button", name="Xử lý").click()
        page.locator("#alloc-rows .alloc-row select").select_option(inv_b["id"])
        page.locator("#exc-note").fill(f"Phụ huynh báo miệng: tiền của em Bình {tag}")
        page.get_by_role("button", name="Gán vào phiếu").click()
        page.locator("dialog.confirm").get_by_role("button", name="Gán vào phiếu").click()
        expect(page.locator("#status")).to_contain_text("Đã gán")
    done.append("B: không mã → mục lệch → gán tay")

    # --- Phiên mới đọc lại: cả hai phiếu đã thu, sổ về 0, không còn mục lệch mở của lần này.
    with new_context(browser) as ctx:
        page = ctx.new_page()
        login_ui(page, origin, accountant["email"], accountant["password"])
        open_view(page, "invoices")
        expect(row(page, names[0])).to_contain_text("Đã thu")
        expect(row(page, names[1])).to_contain_text("Đã thu")
        open_view(page, "exceptions")
        expect(page.locator("table", has_text=f"e2e {tag}")).to_have_count(0)
    for sid in students:
        require(api.must(200, "GET", f"/v1/students/{sid}/ledger", token=token)["balance_vnd"] == 0, "sổ công nợ chưa về 0")
    done.append("phiên mới đọc lại: phiếu đã thu, sổ = 0")

    # --- axe ở các màn kế toán (một mục lệch mới để màn xử lý có dữ liệu), desktop và điện thoại.
    api.bank_transfer(secret, account, 50_000, f"e2e {tag} axe chuyen nham")
    for label, size in (("1280", {"width": 1280, "height": 900}), ("390", {"width": 390, "height": 844})):
        with new_context(browser) as ctx:
            page = ctx.new_page()
            page.set_viewport_size(size)
            login_ui(page, origin, accountant["email"], accountant["password"])
            for view in ACCOUNTANT_VIEWS:
                open_view(page, view)
                if view == "exceptions":
                    row(page, f"e2e {tag} axe").get_by_role("button", name="Xử lý").click()
                    expect(page.locator("#exc-panel select")).to_be_visible()
                axe_check(page, axe_source, f"{label}px/{view}")
    done.append("axe: hoá đơn, công nợ, giao dịch lệch (mở bảng xử lý), đối soát × 1280/390px")
    return done


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--origin", required=True)
    p.add_argument("--email", required=True)
    p.add_argument("--password", default=os.environ.get("E2E_PASSWORD"))
    p.add_argument("--secret", default=os.environ.get("SEPAY_WEBHOOK_SECRET"))
    p.add_argument("--account", required=True)
    a = p.parse_args()
    if not a.password or not a.secret:
        p.error("cần --password (hoặc E2E_PASSWORD) và --secret (hoặc SEPAY_WEBHOOK_SECRET)")
    axe_source = AXE_FILE.read_text(encoding="utf-8")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("XT_E2E_CHROMIUM") or None)
        try:
            steps = collection_flows(browser, a.origin, lambda b: b.new_context(), {"email": a.email, "password": a.password}, a.secret, a.account, axe_source)
        except (CollectionFailure, AssertionError) as exc:
            print(f"collection: {exc}", file=sys.stderr)
            return 1
        finally:
            browser.close()
    print("\n".join(steps))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
