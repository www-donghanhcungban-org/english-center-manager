"""Kiểm UI/UX trên trình duyệt thật theo mô-đun 06-design-ux: theme sáng/tối, bàn phím và focus, tiêu đề trang, trạng thái
(đang tải, rỗng, lỗi, mất mạng, thử lại), xác nhận hành động không đảo ngược, giảm chuyển động, tương phản cao, 320 px, chữ 200%.

Mỗi bước ghi ID yêu cầu (UX-*) mà nó đo, để docs/ux/UX-EVAL.md trỏ về đúng lệnh kiểm. Chạy được với bản dev cục bộ:

  python3 tests_e2e/pack_ux.py --origin http://127.0.0.1:4317 --email … --password …
"""

from __future__ import annotations

import argparse
import os
import re
import secrets
import sys
from collections.abc import Callable
from datetime import datetime

from playwright.sync_api import Browser, BrowserContext, Page, Route, expect, sync_playwright

from pack_collection import AXE_FILE, VN, Api, CollectionFailure, axe_check, login_ui, open_view, require

MANAGER_VIEWS = [
    "students", "classes", "attendance", "timesheet", "payroll", "invoices",
    "receivables", "exceptions", "reconcile", "branches", "teachers", "users",
]  # fmt: skip
APP = "Quản lý trung tâm"
DARK_BG = "rgb(13, 23, 19)"  # --surface-page của theme tối
INTERNALS = re.compile(r"stack|sql|select |exception|undefined|\bat \w+\(|TypeError|ECONN", re.I)


def size(width: int, height: int = 900) -> dict[str, int]:
    return {"width": width, "height": height}


def theme_of(page: Page) -> str:
    return page.evaluate("document.documentElement.dataset.theme")


def set_theme(page: Page, wanted: str) -> None:
    """Bấm nút đổi giao diện (tự động → sáng → tối) cho tới khi đúng lựa chọn."""
    label = {"light": "Giao diện: Sáng", "dark": "Giao diện: Tối", "auto": "Giao diện: Tự động"}[wanted]
    toggle = page.locator(".theme-toggle:visible").first
    for _ in range(3):
        if label in (toggle.text_content() or ""):
            return
        toggle.click()
    require(label in (toggle.text_content() or ""), f"không đặt được theme {wanted}")


def h1_focused(page: Page) -> bool:
    return page.evaluate("document.activeElement?.tagName === 'H1'")


def login_page(browser: Browser, origin: str, new_context: Callable[[Browser], BrowserContext], axe: str) -> list[str]:
    done: list[str] = []
    for width in (1280, 390, 320):
        for scheme in ("light", "dark"):
            with new_context(browser) as ctx:
                page = ctx.new_page()
                page.set_viewport_size(size(width))
                page.emulate_media(color_scheme=scheme)
                page.goto(origin + "/")
                require(page.title() == f"Đăng nhập · {APP}", f"tiêu đề trang đăng nhập sai: {page.title()}")
                require(theme_of(page) == scheme, f"theo hệ điều hành {scheme}: theme = {theme_of(page)}")
                axe_check(page, axe, f"đăng nhập {width}px/{scheme}")
    done.append("UX-A11Y-001/012/013, UX-RESP-001, UX-DS-008: đăng nhập × 1280/390/320 px × sáng/tối — axe 0 lỗi, không tràn ngang, tiêu đề riêng")

    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.goto(origin + "/")
        viewport = page.locator('meta[name="viewport"]').get_attribute("content") or ""
        require("viewport-fit=cover" in viewport and "maximum-scale" not in viewport and "user-scalable" not in viewport, f"meta viewport: {viewport}")
        require(page.locator('meta[name="color-scheme"]').get_attribute("content") == "light dark", "thiếu meta color-scheme")
        page.keyboard.press("Tab")
        focused = page.evaluate("document.activeElement?.textContent.trim()")
        require(focused.startswith("Bỏ qua"), f"phần tử focus đầu tiên phải là liên kết bỏ qua: {focused!r}")
        box = page.evaluate("(() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.left >= 0; })()")
        require(box, "liên kết bỏ qua khi focus phải hiện trong khung nhìn")
    done.append("UX-A11Y-016/020, UX-RESP-002/006, UX-DS-009: viewport không chặn zoom, có safe-area; Tab đầu tiên → liên kết bỏ qua hiện rõ")

    with new_context(browser) as ctx:
        ctx.add_init_script("try { localStorage.setItem('theme', 'dark'); } catch {}")
        page = ctx.new_page()
        page.emulate_media(color_scheme="light")
        page.goto(origin + "/", wait_until="domcontentloaded")
        bg = page.evaluate("getComputedStyle(document.documentElement).backgroundColor")
        require(bg == DARK_BG and theme_of(page) == "dark", f"khung hình đầu phải đã là theme tối đã lưu: {bg}")
        require(page.evaluate("document.documentElement.style.colorScheme || getComputedStyle(document.documentElement).colorScheme") == "dark", "color-scheme không theo theme")
    done.append("UX-DS-004/007/009: theme tối đã lưu áp dụng ngay khung hình đầu (không nháy), color-scheme khớp")

    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.emulate_media(color_scheme="dark")
        page.goto(origin + "/")
        set_theme(page, "auto")
        require(theme_of(page) == "dark", "chế độ tự động phải theo hệ điều hành (tối)")
        page.emulate_media(color_scheme="light")
        expect(page.locator("html")).to_have_attribute("data-theme", "light")
        set_theme(page, "dark")
        page.reload()
        require(theme_of(page) == "dark" and "Tối" in (page.locator(".theme-toggle").first.text_content() or ""), "lựa chọn theme không được nhớ sau tải lại")
        page.emulate_media(contrast="more")
        muted = page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--text-muted').trim()")
        main = page.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--text-main').trim()")
        require(muted == main, f"prefers-contrast: more phải đổi token ({muted} ≠ {main})")
    done.append("UX-DS-007/008/017: theo hệ điều hành khi chưa chọn, nhớ lựa chọn sau tải lại, prefers-contrast: more đổi token")

    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.goto(origin + "/")
        page.locator("#email").fill("khong-co@example.test")
        page.locator("#password").fill("sai-mat-khau-12345")
        page.locator("#login-form").get_by_role("button", name="Đăng nhập").click()
        status = page.locator("#status")
        expect(status).to_contain_text("chưa đúng")
        expect(status).to_have_attribute("role", "alert")
        expect(page.locator("#password")).to_have_attribute("aria-invalid", "true")
        expect(page.locator("#password")).to_be_focused()
        require(page.locator("#email").input_value() == "khong-co@example.test", "đăng nhập lỗi không được xoá email đã nhập")
        page.locator("#password").type("x")
        expect(page.locator("#password")).not_to_have_attribute("aria-invalid", "true")
    done.append("UX-A11Y-019/025, UX-STATE-007, UX-CONTENT-004: đăng nhập sai → thông báo role=alert nêu cách sửa, focus + aria-invalid ở ô mật khẩu, giữ email")
    return done


def seed(api: Api, token: str, tag: str) -> dict[str, str]:
    branch = api.must(201, "POST", "/v1/branches", {"name": f"UX {tag}"}, token)["id"]
    cls = api.must(201, "POST", "/v1/classes", {"branch_id": branch, "name": f"UX lớp {tag}", "tuition_rule": {"type": "monthly", "amount_vnd": 900_000}}, token)["id"]
    name = f"Lê Văn {tag}"
    sid = api.must(201, "POST", "/v1/students", {"full_name": name, "birth_date": "2001-02-03", "branch_id": branch}, token)["id"]
    api.must(201, "POST", "/v1/enrollments", {"student_id": sid, "class_id": cls, "start_date": "2020-01-01"}, token)
    api.must(200, "POST", "/v1/invoices/generate", {"period": datetime.now(VN).strftime("%Y-%m"), "class_id": cls}, token)
    return {"student": name}


def manager_views(browser: Browser, origin: str, new_context: Callable[[Browser], BrowserContext], manager: dict[str, str], axe: str) -> list[str]:
    done: list[str] = []
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(size(1280))
        login_ui(page, origin, manager["email"], manager["password"])
        expect(page.locator("#view h1")).to_be_focused()
        require(page.title().endswith(f" · {APP}") and not page.title().startswith("Đăng nhập"), f"tiêu đề sau đăng nhập: {page.title()}")
        first = page.evaluate(
            """() => [...document.querySelectorAll('a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])')]
                .find(e => e.offsetParent !== null)?.textContent.trim()"""
        )
        require((first or "").startswith("Bỏ qua tới nội dung chính"), f"phần tử tab đầu tiên trong ứng dụng phải là liên kết bỏ qua: {first!r}")
        page.locator(".skip-link", has_text="nội dung chính").focus()
        page.keyboard.press("Enter")
        require(page.evaluate("document.activeElement?.id") == "view", "liên kết bỏ qua phải chuyển focus vào #view")
        done.append("UX-A11Y-020/012: đăng nhập xong focus vào tiêu đề; Tab → 'Bỏ qua tới nội dung chính' → focus vào nội dung")

        titles: set[str] = set()
        for view in MANAGER_VIEWS:
            open_view(page, view)
            expect(page.locator("#view h1"), f"{view}: sau khi chuyển màn focus phải ở tiêu đề h1").to_be_focused()
            heading = page.locator("#view h1").inner_text()
            require(page.title() == f"{heading} · {APP}", f"{view}: tiêu đề {page.title()!r}")
            titles.add(page.title())
            require(page.locator("#view h1").count() == 1, f"{view}: phải có đúng một h1")
        require(len(titles) == len(MANAGER_VIEWS), "mỗi màn phải có tiêu đề trang riêng")
        done.append("UX-A11Y-012: 12 màn quản lý — tiêu đề trang riêng, một h1, focus vào h1 khi chuyển màn")

        for label, width, scheme in (("1280/sáng", 1280, "light"), ("1280/tối", 1280, "dark"), ("360/tối", 360, "dark"), ("320/sáng", 320, "light")):
            page.set_viewport_size(size(width))
            set_theme(page, scheme)
            for view in MANAGER_VIEWS:
                open_view(page, view)
                axe_check(page, axe, f"{label}px/{view}")
        done.append("UX-A11Y-001/002/006/013/028, UX-DS-003, UX-RESP-001: 12 màn quản lý × (1280 sáng, 1280 tối, 360 tối, 320 sáng) — axe wcag22aa 0 lỗi, không tràn ngang")

        page.set_viewport_size(size(360))
        for view in ("students", "invoices", "payroll", "exceptions"):
            open_view(page, view)
            small = page.evaluate(
                """() => [...document.querySelectorAll('#view button, #view select, #view textarea, #view input:not([type=radio]):not([type=checkbox])')]
                    .filter(e => e.offsetParent !== null).map(e => [e.tagName, e.getBoundingClientRect().height, e.textContent.trim().slice(0, 20)])
                    .filter(([, h]) => h < 43.5)"""
            )
            require(not small, f"{view}: điều khiển cao dưới 44 px ở 360 px: {small[:3]}")
            fonts = page.evaluate("""() => [...document.querySelectorAll('#view input, #view select, #view textarea')]
                .filter(e => e.offsetParent !== null).map(e => parseFloat(getComputedStyle(e).fontSize)).filter(f => f < 16)""")
            require(not fonts, f"{view}: cỡ chữ ô nhập < 16 px ở 360 px (iOS tự phóng to)")
        done.append("UX-RESP-003/014: ở 360 px mọi nút/ô nhập cao ≥ 44 px, cỡ chữ ô nhập ≥ 16 px")

        page.set_viewport_size(size(1280))
        set_theme(page, "light")
        page.evaluate("document.documentElement.style.fontSize = '200%'")
        for view in ("students", "invoices", "payroll"):
            open_view(page, view)
            axe_check(page, axe, f"chữ 200%/{view}")
            require(page.locator("#menu button").count() >= 10 and page.locator("#menu button").first.is_visible(), "menu mất ở chữ 200%")
        page.evaluate("document.documentElement.style.fontSize = ''")
        done.append("UX-A11Y-013, UX-RESP-017: chữ phóng 200% — không mất nội dung/chức năng, không tràn ngang")

        page.set_viewport_size(size(390, 844))
        open_view(page, "students")
        page.locator("#s-name").fill("Giữ nguyên khi xoay")
        page.set_viewport_size(size(844, 390))
        require(page.locator("#s-name").input_value() == "Giữ nguyên khi xoay", "xoay màn hình làm mất dữ liệu đã nhập")
        require(not page.evaluate("document.documentElement.scrollWidth > document.documentElement.clientWidth"), "xoay ngang bị tràn")
        done.append("UX-RESP-016: xoay 390×844 ↔ 844×390 giữa chừng biểu mẫu không mất dữ liệu, không tràn ngang")

        page.set_viewport_size(size(1280))
        page.emulate_media(forced_colors="active")
        open_view(page, "students")
        current = page.locator('#menu button[aria-current="page"]')
        require(page.evaluate("el => getComputedStyle(el).textDecorationLine", current.element_handle()) == "underline", "forced-colors: mục đang chọn phải phân biệt không chỉ bằng màu")
        page.emulate_media(forced_colors="none")
        done.append("UX-A11Y-026: forced-colors — mục đang chọn vẫn nhận ra được (gạch chân + viền)")
    return done


def states(browser: Browser, origin: str, new_context: Callable[[Browser], BrowserContext], manager: dict[str, str], axe: str, student: str) -> list[str]:
    done: list[str] = []
    with new_context(browser) as ctx:
        page = ctx.new_page()
        page.set_viewport_size(size(1280))
        login_ui(page, origin, manager["email"], manager["password"])

        open_view(page, "students")
        expect(page.locator("table tbody tr", has_text=student)).to_contain_text("03/02/2001")
        done.append("UX-CONTENT-015: ngày hiển thị theo vi-VN (03/02/2001)")

        page.locator('#menu button[data-view="branches"]').click()
        name = f"Hai lần {secrets.token_hex(3)}"
        page.locator("#b-name").fill(name)
        posts: list[str] = []

        def count_post(route: Route) -> None:
            if route.request.method == "POST":
                posts.append(route.request.url)
            route.fallback()

        page.route("**/v1/branches", count_post)
        page.locator("form.card button[type=submit]").dblclick()
        expect(page.locator("#status")).to_contain_text("Đã thêm cơ sở")
        require(len(posts) == 1, f"bấm đúp chỉ được gửi một yêu cầu, đã gửi {len(posts)}")
        page.unroute("**/v1/branches", count_post)
        done.append("UX-STATE-006: bấm đúp nút gửi chỉ tạo một yêu cầu")

        page.locator("#b-name").fill("Giữ khi lỗi")
        page.route("**/v1/branches", lambda r: r.fulfill(status=500, json={"error": "internal", "detail": "SELECT * FROM secret"}) if r.request.method == "POST" else r.fallback())
        page.locator("form.card button[type=submit]").click()
        status = page.locator("#status")
        expect(status).to_have_attribute("role", "alert")
        expect(status).to_have_class(re.compile(r"\berror\b"))
        require(not INTERNALS.search(status.inner_text()), f"thông báo lỗi lộ chi tiết nội bộ: {status.inner_text()}")
        require(page.locator("#b-name").input_value() == "Giữ khi lỗi", "lỗi máy chủ xoá dữ liệu đã nhập")
        page.unroute("**/v1/branches")
        page.locator("form.card button[type=submit]").click()
        expect(page.locator("#status")).to_contain_text("Đã thêm cơ sở")
        expect(page.locator("#status")).to_have_attribute("role", "status")
        done.append("UX-STATE-005/007, UX-A11Y-019, UX-CONTENT-004: lỗi 500 → role=alert, không lộ SQL/stack, giữ dữ liệu đã nhập; thử lại thành công → role=status")

        held: list[Route] = []
        page.route("**/v1/teachers", lambda r: held.append(r))
        page.locator('#menu button[data-view="teachers"]').click()
        expect(page.locator(".skeleton")).to_be_visible()
        require(page.evaluate("document.getAnimations().length") > 0, "khung chờ phải có chuyển động khi chưa giảm chuyển động")
        expect(page.locator("#view [aria-busy=true]")).to_have_count(1)
        held[0].fallback()
        expect(page.locator(".skeleton")).to_have_count(0)
        expect(page.locator("#t-name")).to_be_visible()
        page.unroute("**/v1/teachers")
        done.append("UX-STATE-002/003: tải chậm hiện khung chờ giữ chỗ (aria-busy), xong thì thay bằng nội dung")

        page.emulate_media(reduced_motion="reduce")
        page.route("**/v1/teachers", lambda r: held.append(r))
        page.locator('#menu button[data-view="teachers"]').click()
        expect(page.locator(".skeleton")).to_be_visible()
        running = page.evaluate("document.getAnimations().map(a => (a.animationName || a.transitionProperty) + ' @ ' + (a.effect.target.className || a.effect.target.tagName))")
        require(not running, f"prefers-reduced-motion: reduce vẫn còn animation đang chạy: {running}")
        held[-1].fallback()
        expect(page.locator("#t-name")).to_be_visible()
        page.unroute("**/v1/teachers")
        page.emulate_media(reduced_motion="no-preference")
        done.append("UX-VISUAL-001, UX-A11Y-023: reduced-motion → 0 animation đang chạy")

        page.route("**/v1/classes", lambda r: r.fulfill(status=500, json={"error": "internal"}))
        page.locator('#menu button[data-view="classes"]').click()
        card = page.locator(".error-card")
        expect(card).to_contain_text("Chưa tải được màn hình này")
        require(not INTERNALS.search(card.inner_text()), "thẻ lỗi lộ chi tiết nội bộ")
        page.unroute("**/v1/classes")
        card.get_by_role("button", name="Thử lại").click()
        expect(page.locator("#c-name")).to_be_visible()
        expect(page.locator(".error-card")).to_have_count(0)
        done.append("UX-STATE-005: màn tải lỗi → thẻ lỗi có 'Thử lại', bấm lại tải được")

        ctx.set_offline(True)
        page.route("**/v1/**", lambda r: r.abort("internetdisconnected"))
        expect(page.locator("#net-banner")).to_be_visible()
        expect(page.locator("#net-banner")).to_contain_text("Mất kết nối mạng")
        page.locator('#menu button[data-view="teachers"]').click()
        expect(page.locator("#status")).to_contain_text("Mất kết nối")
        expect(page.locator(".error-card").get_by_role("button", name="Thử lại")).to_be_visible()
        ctx.set_offline(False)
        page.unroute("**/v1/**")
        expect(page.locator("#net-banner")).to_be_hidden()
        page.locator(".error-card").get_by_role("button", name="Thử lại").click()
        expect(page.locator("#t-name")).to_be_visible()
        done.append("UX-STATE-015/005: mất mạng → banner, thông báo 'Mất kết nối', thẻ lỗi; có mạng lại → banner ẩn, Thử lại thành công")

        page.route("**/v1/payment-exceptions*", lambda r: r.fulfill(json={"items": []}))
        open_view(page, "exceptions")
        expect(page.locator(".empty")).to_contain_text("Không có giao dịch lệch nào đang chờ xử lý")
        page.locator("#f-reason").select_option(index=1)
        page.get_by_role("button", name="Lọc giao dịch").click()
        expect(page.locator(".empty")).to_contain_text("khớp bộ lọc")
        expect(page.locator(".empty")).to_contain_text("Tất cả")
        page.unroute("**/v1/payment-exceptions*")
        page.evaluate("sessionStorage.clear()")
        done.append("UX-STATE-004, UX-CONTENT-011: trạng thái rỗng có bước tiếp theo; 'rỗng do lọc' khác 'rỗng thật'")

        voids: list[str] = []

        def count_void(route: Route) -> None:
            voids.append(route.request.url)
            route.fallback()

        open_view(page, "invoices")
        page.route("**/void", count_void)
        row = page.locator("table tbody tr", has_text=student)
        opener = row.get_by_role("button", name="Hủy phiếu")
        opener.click()
        dialog = page.locator("dialog.confirm")
        expect(dialog).to_be_visible()
        expect(dialog).to_have_attribute("aria-labelledby", "confirm-title")
        expect(dialog).to_contain_text(student)
        expect(dialog.get_by_role("button", name="Giữ lại")).to_be_focused()
        axe_check(page, axe, "hộp thoại xác nhận (sáng)")
        for _ in range(4):  # nền bị inert: Tab chỉ xoay trong hộp thoại (hoặc ra khỏi trang), không tới điều khiển nền
            page.keyboard.press("Tab")
            outside = page.evaluate(
                "(() => { const a = document.activeElement; return a !== document.body && a !== document.documentElement && !document.querySelector('dialog.confirm').contains(a); })()"
            )
            require(not outside, "Tab rời hộp thoại modal vào điều khiển của trang nền")
        page.keyboard.press("Escape")
        expect(dialog).to_have_count(0)
        require(not voids, "Esc phải hủy, không được gọi API hủy phiếu")
        expect(opener).to_be_focused()
        opener.click()
        dialog.get_by_role("button", name="Hủy phiếu").click()
        expect(page.locator("#status")).to_contain_text("Đã hủy phiếu")
        require(len(voids) == 1, "xác nhận phải gọi API đúng một lần")
        expect(page.locator("table tbody tr", has_text=student)).to_contain_text("Đã hủy")
        page.unroute("**/void", count_void)
        done.append("UX-STATE-008, UX-A11Y-014, UX-CONTENT-003: hủy phiếu cần xác nhận — nêu rõ đối tượng/hậu quả, mặc định 'Giữ lại', focus nhốt trong hộp thoại, Esc hủy và trả focus, xác nhận gọi API đúng một lần")
    return done


def ux_flows(browser: Browser, origin: str, new_context: Callable[[Browser], BrowserContext], manager: dict[str, str], axe: str) -> list[str]:
    api = Api(origin)
    token = api.login(manager["email"], manager["password"])
    tag = secrets.token_hex(4)
    data = seed(api, token, tag)
    return [
        *login_page(browser, origin, new_context, axe),
        *manager_views(browser, origin, new_context, manager, axe),
        *states(browser, origin, new_context, manager, axe, data["student"]),
    ]


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--origin", required=True)
    p.add_argument("--email", required=True)
    p.add_argument("--password", default=os.environ.get("E2E_PASSWORD"))
    a = p.parse_args()
    if not a.password:
        p.error("cần --password (hoặc E2E_PASSWORD)")
    axe = AXE_FILE.read_text(encoding="utf-8")
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("XT_E2E_CHROMIUM") or None)
        try:
            steps = ux_flows(browser, a.origin, lambda b: b.new_context(service_workers="block"), {"email": a.email, "password": a.password}, axe)
        except (CollectionFailure, AssertionError) as exc:
            print(f"ux: {exc}", file=sys.stderr)
            return 1
        finally:
            browser.close()
    print("\n".join(steps))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
