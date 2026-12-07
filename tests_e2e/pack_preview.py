"""Kiểm luồng danh mục (đăng nhập, tạo cơ sở, đọc lại ở phiên mới) và luồng thu học phí (A: thu tự động, B: lệch → gán tay,
axe ở màn kế toán; xem pack_collection.py) , luồng điểm danh và cổng phụ huynh 360 px (pack_attendance.py, pack_parent.py) trên bản dev của dự án sinh từ gói web-api-ts.

Chạy từ gốc dự án sau `xt.py deploy run --env dev`. File bằng chứng chỉ ghi sau khi trình duyệt
thấy dữ liệu đã lưu trong hai phiên tách biệt và bản đang phục vụ khớp artifact đã kiểm.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
from uuid import uuid4

from playwright.sync_api import Browser, BrowserContext, Error, Page, Route, expect, sync_playwright

from pack_attendance import attendance_flow
from pack_collection import AXE_FILE, collection_flows
from pack_parent import parent_flow
from pack_payroll import payroll_flow
from pack_ux import ux_flows


PREVIEW_ORIGIN = "http://127.0.0.1:4317"


def require(condition: bool, reason: str) -> None:
    if not condition:
        raise ValueError(reason)


def confirmed_candidate() -> tuple[dict, str]:
    ledger = json.loads(Path("docs/ops/DEPLOYS.json").read_text(encoding="utf-8"))
    state = ledger["envs"]["dev"]
    current = state["current"]
    require(not state["unknown"] and current["result"] == "deployed", "Chưa có bản dev được xác nhận")
    require(current["url"] == PREVIEW_ORIGIN, "Receipt phải trỏ đúng origin của adapter preview")
    digest = hashlib.sha256(Path("dist/app.tgz").read_bytes()).hexdigest()
    artifacts = {a["path"]: a["sha256"] for a in current["artifacts"]}
    require(artifacts.get("dist/app.tgz") == digest, "Artifact cục bộ khác receipt")
    return current, digest


def preview_request(route: Route) -> None:
    # Đóng context khi còn request đang bay làm route.fetch/fulfill/dispose nổ "has been closed" ở luồng nền,
    # rồi lỗi đó văng vào lệnh Playwright kế tiếp. Chỉ bỏ qua đúng lỗi đóng context; lỗi khác vẫn nổ.
    try:
        _forward_request(route)
    except Error as error:
        if "has been closed" not in str(error):
            raise


def _forward_request(route: Route) -> None:
    # Kiểm từng request và không cho một phản hồi redirect chuyển request đã duyệt sang origin khác.
    if not route.request.url.startswith(PREVIEW_ORIGIN + "/"):
        route.abort()
        return
    response = route.fetch(max_redirects=0)
    try:
        if 300 <= response.status < 400:
            route.abort()
        else:
            route.fulfill(response=response)
    finally:
        response.dispose()


def preview_context(browser: Browser) -> BrowserContext:
    context = browser.new_context(service_workers="block")
    context.route("**/*", preview_request)
    # Ứng dụng dùng HTTP. Phiên có tài khoản thử không cần mở WebSocket.
    context.route_web_socket("**/*", lambda socket: socket.close())
    return context


def login(page: Page, account: dict[str, str]) -> None:
    page.goto(PREVIEW_ORIGIN + "/")
    require(page.url == PREVIEW_ORIGIN + "/", "Trang đăng nhập phải thuộc origin preview")
    page.locator("#email").fill(account["email"])
    page.locator("#password").fill(account["password"])
    with page.expect_response(lambda r: r.url == PREVIEW_ORIGIN + "/v1/login" and r.request.method == "POST") as result:
        page.locator("#login-form").get_by_role("button", name="Đăng nhập").click()
    require(result.value.status == 200, "Không đăng nhập được vào API")
    expect(page.locator("#menu")).to_be_visible()


def served_digest(context: BrowserContext, expected_digest: str) -> str:
    health_url = PREVIEW_ORIGIN + "/healthz"
    health = context.request.get(health_url, max_redirects=0)
    require(health.url == health_url and health.status == 200, "HTTP /healthz không thành công")
    observed = health.json()["digest"]
    require(observed == expected_digest, "Digest HTTP khác ứng viên")
    return observed


def open_branches(page: Page) -> None:
    page.locator('#menu button[data-view="branches"]').click()
    expect(page.locator("#b-name")).to_be_visible()


def browser_flow(expected_digest: str, account: dict[str, str]) -> str:
    name = "Cơ sở kiểm thử " + uuid4().hex[:12]
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("XT_E2E_CHROMIUM"))
        with preview_context(browser) as first:
            observed = served_digest(first, expected_digest)
            page = first.new_page()
            login(page, account)
            open_branches(page)
            page.locator("#b-name").fill(name)
            with page.expect_response(
                lambda r: r.url == PREVIEW_ORIGIN + "/v1/branches" and r.request.method == "POST"
            ) as saved:
                page.locator("form.card").get_by_role("button", name="Thêm").click()
            require(saved.value.status == 201, "API chưa tạo cơ sở")
            branch_id = saved.value.json()["id"]
            require(bool(branch_id), "API không trả id cơ sở")
            expect(page.locator("table")).to_contain_text(name)
        with preview_context(browser) as second:
            page = second.new_page()
            login(page, account)
            with page.expect_response(
                lambda r: r.url == PREVIEW_ORIGIN + "/v1/branches" and r.request.method == "GET"
            ) as loaded:
                open_branches(page)
            require(loaded.value.status == 200, "Không lấy lại được cơ sở từ API")
            matches = [item for item in loaded.value.json()["items"] if item["id"] == branch_id]
            require(len(matches) == 1 and matches[0]["name"] == name, "Cơ sở không tồn tại ở phiên mới")
            expect(page.locator("table")).to_contain_text(name)
        browser.close()
    return observed


def collection_check(account: dict, sepay: dict) -> list[str]:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("XT_E2E_CHROMIUM") or None)
        try:
            axe = AXE_FILE.read_text(encoding="utf-8")
            return [
                *collection_flows(
                    browser, PREVIEW_ORIGIN, preview_context, account, sepay["secret"], sepay["account"], axe
                ),
                *attendance_flow(browser, PREVIEW_ORIGIN, preview_context, account, axe),
                *payroll_flow(browser, PREVIEW_ORIGIN, preview_context, account, axe),
                *ux_flows(browser, PREVIEW_ORIGIN, preview_context, account, axe),
                *parent_flow(
                    browser, PREVIEW_ORIGIN, preview_context, account, sepay["secret"], sepay["account"], axe
                ),
            ]
        finally:
            browser.close()


def preview_receipt(output: Path) -> None:
    start = time.monotonic()
    current, artifact = confirmed_candidate()
    result = subprocess.run(
        ["node", "scripts/dev-preview.mjs", "credentials"], capture_output=True, text=True, check=True, timeout=10
    )
    access = json.loads(result.stdout)
    account = access["owner"]
    observed = browser_flow(current["subject"]["digest"], account)
    collection = collection_check(account, access["sepay"])
    require(current["served_digest"] == observed, "Digest HTTP không khớp receipt")
    run_url = os.environ.get("GITHUB_RUN_ID")
    if run_url:
        run_url = f"{os.environ['GITHUB_SERVER_URL']}/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{run_url}"
    proof = {
        "schema": 1,
        "result": "passed",
        "subject": current["subject"],
        "served_digest": observed,
        "artifact_sha256": artifact,
        "checks": ["login", "create-branch", "reload-branch", *collection],
        "elapsed_seconds": round(time.monotonic() - start, 3),
        "run_url": run_url,
    }
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=output.parent, delete_on_close=False) as draft:
        json.dump(proof, draft, ensure_ascii=False, indent=2)
        draft.write("\n")
        draft.close()
        os.link(draft.name, output)
    print(f"Đã xác nhận luồng danh mục và luồng thu học phí ở bản {observed}.")


def ui_matrix(axe: Path, output: Path) -> int:
    from pack_ui_matrix import MatrixFailure, matrix

    try:
        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=os.environ.get("XT_E2E_CHROMIUM") or None)
            try:
                matrix(browser, PREVIEW_ORIGIN, axe, output)
            finally:
                browser.close()
    except (MatrixFailure, AssertionError) as exc:
        print(f"pack-ui: {exc}", file=sys.stderr)
        return 1
    except (Error, OSError) as exc:
        print(f"pack-ui: chưa đo đủ ma trận trình duyệt: {exc}", file=sys.stderr)
        return 2
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--output", type=Path, help="ghi biên nhận bản dev đã triển khai")
    mode.add_argument("--ui-matrix", type=Path, help="thư mục bằng chứng ma trận UI trên starter")
    parser.add_argument("--axe", type=Path, help="đường dẫn axe đã ghim, dùng cùng --ui-matrix")
    args = parser.parse_args()
    if args.ui_matrix is not None:
        if args.axe is None or not args.axe.is_file():
            parser.error("--ui-matrix cần --axe trỏ đến tệp axe đã ghim.")
        return ui_matrix(args.axe.resolve(), args.ui_matrix)
    if args.axe is not None:
        parser.error("--axe dùng cùng --ui-matrix.")
    if args.output.exists() or args.output.is_symlink():
        parser.error("Đích bằng chứng đã tồn tại. Hãy chọn tên mới hoặc chạy bash tests_e2e/preview.sh.")
    preview_receipt(args.output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
