"""Cổng phụ huynh trên điện thoại 360 px (T-020): xem khoản cần đóng + QR chuyển khoản, chuyển khoản đúng mã → khoản biến mất.

Chạy trên bản đang phục vụ; tiền đề như pack_collection.py (trung tâm đã khai tài khoản ngân hàng, biết bí mật webhook). Nếu tài
khoản chưa khai mã BIN ngân hàng thì QR vắng mặt — bước kiểm QR chỉ chạy khi API báo có `bank_bin`.
  python3 tests_e2e/pack_parent.py --origin http://127.0.0.1:3000 --email … --password … --secret … --account 0011223344
"""

from __future__ import annotations

import argparse
import os
import secrets
import sys
from collections.abc import Callable
from datetime import datetime, timedelta, timezone

from playwright.sync_api import Browser, BrowserContext, expect, sync_playwright

from pack_collection import AXE_FILE, Api, CollectionFailure, axe_check, login_ui, open_view, require

VN = timezone(timedelta(hours=7))
PHONE = {"width": 360, "height": 740}


def parent_flow(
    browser: Browser,
    origin: str,
    new_context: Callable[[Browser], BrowserContext],
    manager: dict[str, str],
    secret: str,
    account: str,
    axe_source: str,
) -> list[str]:
    api = Api(origin)
    tag = secrets.token_hex(4)
    token = api.login(manager["email"], manager["password"])
    branch = api.must(201, "POST", "/v1/branches", {"name": f"CS-{tag}"}, token)["id"]
    cls = api.must(201, "POST", "/v1/classes", {"branch_id": branch, "name": f"Lớp PH {tag}", "tuition_rule": {"type": "monthly", "amount_vnd": 1_800_000}}, token)["id"]
    child = f"Em Na {tag}"
    sid = api.must(201, "POST", "/v1/students", {"full_name": child, "birth_date": "2005-05-05", "branch_id": branch}, token)["id"]
    api.must(201, "POST", "/v1/enrollments", {"student_id": sid, "class_id": cls, "start_date": "2020-01-01"}, token)
    parent = {"email": f"ph-{tag}@example.test", "password": secrets.token_urlsafe(18)}
    pid = api.must(201, "POST", "/v1/users", {**parent, "role": "parent"}, token)["id"]
    # Học viên ≥ 16 tuổi (đang học ngay; dưới 16 phải qua bước đồng ý của người đại diện, ngoài phạm vi bài này).
    api.must(201, "POST", f"/v1/students/{sid}/guardians", {"user_id": pid}, token)
    period = datetime.now(VN).strftime("%Y-%m")
    api.must(200, "POST", "/v1/invoices/generate", {"period": period, "class_id": cls}, token)
    ptoken = api.login(parent["email"], parent["password"])
    pay = api.must(200, "GET", "/v1/parent/payments", token=ptoken)
    kids = [k for k in pay["children"] if k["student_id"] == sid]
    require(len(kids) == 1 and len(kids[0]["invoices"]) == 1, f"phụ huynh chưa thấy khoản cần đóng của con: {pay}")
    inv = kids[0]["invoices"][0]
    has_qr = bool(pay["bank"] and pay["bank"]["bank_bin"])
    done: list[str] = []

    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, parent["email"], parent["password"])
        open_view(page, "ledger")
        card = page.locator(".card", has_text=child)
        expect(card).to_contain_text("Còn nợ: 1.800.000")
        expect(card.locator(".code")).to_have_text(inv["payment_code"])
        if has_qr:
            expect(card.locator("svg.qr")).to_be_visible()
            expect(card.locator("svg.qr")).to_have_attribute("aria-label", f"Mã QR chuyển khoản 1.800.000 ₫, nội dung {inv['payment_code']}")
        axe_check(page, axe_source, "360px/cổng phụ huynh (có phiếu cần đóng)")
    done.append("phụ huynh thấy khoản cần đóng" + (" + QR điền sẵn" if has_qr else " (chưa có BIN: không QR)") + " trên 360 px, axe sạch")

    api.bank_transfer(secret, account, inv["amount_vnd"], f"PH {inv['payment_code']} hoc phi")
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(PHONE)
        login_ui(page, origin, parent["email"], parent["password"])
        open_view(page, "ledger")
        card = page.locator(".card", has_text=child)
        expect(card).to_contain_text("Còn nợ: 0")
        expect(card).to_contain_text("Không có khoản nào cần đóng")
        expect(card.locator("svg.qr")).to_have_count(0)
        axe_check(page, axe_source, "360px/cổng phụ huynh (đã đóng đủ)")
    done.append("chuyển khoản đúng mã → phụ huynh thấy hết nợ ở phiên mới")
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
            steps = parent_flow(browser, a.origin, lambda b: b.new_context(), {"email": a.email, "password": a.password}, a.secret, a.account, axe_source)
        except (CollectionFailure, AssertionError) as exc:
            print(f"parent: {exc}", file=sys.stderr)
            return 1
        finally:
            browser.close()
    print("\n".join(steps))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
