#!/usr/bin/env python3
"""Pilot-D browser verification via Playwright (Chromium) against the local nginx TLS endpoint."""
import json
import os
import re
import sys
import time

from playwright.sync_api import sync_playwright

BASE = "https://127.0.0.1:5443"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "docs/assets/pilot")
STATE_OUT = os.path.join(ROOT, ".demo/pilot/browser.json")
os.makedirs(OUT_DIR, exist_ok=True)

with open(os.path.join(ROOT, ".demo/pilot/workspace.json"), encoding="utf-8") as fh:
    ws = json.load(fh)
org_id = ws["org"]["id"]
project_id = ws["project"]["id"]
conversation_id = ws["conversationId"]
lead = {
    "email": "pilot-lead@relayforge.local",
    "password": "Pilot-Lead-2027!",
}
p03 = ws["run"]["pilot"]["cases"]["P-03"]
p05 = ws["run"]["pilot"]["cases"]["P-05"]

result = {
    "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    "baseUrl": BASE,
    "user": lead["email"],
    "shots": [],
    "consoleErrors": [],
    "pageErrors": [],
    "passed": 0,
    "failed": 0,
}


def record(name, route, ok, note="", full_page=False):
    path = os.path.join(OUT_DIR, f"{name}.png")
    result["shots"].append(
        {
            "name": name,
            "route": route,
            "file": f"{name}.png",
            "ok": ok,
            "note": note,
            "fullPage": full_page,
            "bytes": os.path.getsize(path) if os.path.exists(path) else 0,
        }
    )
    if ok:
        result["passed"] += 1
    else:
        result["failed"] += 1
    print(f"[browser] {name}: {'OK' if ok else 'FAIL ' + note}")


with sync_playwright() as p:
    browser = p.chromium.launch(args=["--ignore-certificate-errors"])
    context = browser.new_context(
        ignore_https_errors=True,
        viewport={"width": 1440, "height": 900},
        device_scale_factor=1,
        locale="zh-CN",
    )
    context.add_init_script(
        f"""
        try {{
          localStorage.setItem('rf.console.org', {json.dumps(org_id)});
          localStorage.setItem('rf.console.project', {json.dumps(project_id)});
        }} catch (e) {{}}
        """
    )
    page = context.new_page()

    def on_console(msg):
        if msg.type == "error":
            result["consoleErrors"].append({"url": page.url, "text": msg.text[:400]})

    def on_pageerror(err):
        result["pageErrors"].append({"url": page.url, "text": str(err)[:400]})

    page.on("console", on_console)
    page.on("pageerror", on_pageerror)

    # 1. Login page
    page.goto(f"{BASE}/#/login", wait_until="domcontentloaded")
    page.wait_for_selector("text=登录工作区", timeout=15000)
    page.screenshot(path=os.path.join(OUT_DIR, "login.png"))
    record("login", "#/login", True)

    # 2. Log in as pilot lead
    page.fill('input[type="email"]', lead["email"])
    page.fill('input[type="password"]', lead["password"])
    page.click('button[type="submit"]')
    page.wait_for_selector('[aria-label="退出登录"]', timeout=20000)
    time.sleep(1.5)

    shots = [
        ("workspace", "#/", ["Pilot · Checkout Sandbox", "在线 Agent", "3 / 3"]),
        ("defects", "#/defects", ["Checkout crashes", "Duplicate report"]),
        ("defect-detail", f"#/defects/{p03['defectCaseId']}", ["Discount rounding", "已确认缺陷"]),
        ("defect-rework", f"#/defects/{p03['defectCaseId']}", ["已替代", "已合入", "失败"], True),
        ("work-items", "#/work-items", ["工作项"]),
        ("conversation", f"#/conversations/{conversation_id}", ["Pilot", "Agent"]),
        ("announcements", "#/announcements", ["Pilot"]),
        ("artifacts", "#/artifacts", ["log"]),
        ("agents", "#/agents", ["pilot-test-agent", "pilot-dev-agent", "pilot-verify-agent"]),
        ("access", "#/access", ["Pilot Lead", "Pilot Reviewer", "Pilot Auditor"]),
        ("audit", "#/audit", ["relayforge"]),
        ("health", "#/health", ["worker"]),
    ]

    for entry in shots:
        name, hash_route, expect_any = entry[0], entry[1], entry[2]
        full_page = len(entry) > 3 and entry[3]
        ok = True
        note = ""
        try:
            page.goto(f"{BASE}/{hash_route}", wait_until="domcontentloaded")
            page.wait_for_selector("#root", timeout=10000)
            time.sleep(2.4)
            body_text = page.inner_text("body")
            missing = [needle for needle in expect_any if needle not in body_text]
            if missing:
                ok = False
                note = f"missing text: {missing}"
            page.screenshot(path=os.path.join(OUT_DIR, f"{name}.png"), full_page=full_page)
        except Exception as exc:  # noqa: BLE001
            ok = False
            note = str(exc)[:300]
            try:
                page.screenshot(path=os.path.join(OUT_DIR, f"{name}.png"), full_page=full_page)
            except Exception:  # noqa: BLE001
                pass
        record(name, hash_route, ok, note, full_page)

    # 3. Approvals list (ALL tab) + rejected P-05 decision detail
    try:
        page.goto(f"{BASE}/#/approvals", wait_until="domcontentloaded")
        time.sleep(2.0)
        page.click("text=全部")
        time.sleep(1.0)
        page.screenshot(path=os.path.join(OUT_DIR, "approvals.png"))
        list_text = page.inner_text("body")
        record(
            "approvals",
            "#/approvals",
            "拒绝" in list_text,
            "" if "拒绝" in list_text else "no rejected decision visible",
        )
        page.locator(".decision-item", has_text="P-05").first.click()
        time.sleep(1.2)
        detail_text = page.inner_text("body")
        page.screenshot(path=os.path.join(OUT_DIR, "approval-rejected.png"))
        ok = "已拒绝" in detail_text and "PILOT P-05" in detail_text
        record(
            "approval-rejected",
            f"#/approvals (decision {p05['decisionId']})",
            ok,
            "" if ok else "rejected P-05 detail not visible",
        )
        result["p05ApprovalTextSample"] = re.sub(r"\s+", " ", detail_text)[:700]
    except Exception as exc:  # noqa: BLE001
        record("approvals", "#/approvals", False, str(exc)[:300])
        record("approval-rejected", f"#/approvals/{p05['decisionId']}", False, str(exc)[:300])

    browser.close()

result["consoleErrorCount"] = len(result["consoleErrors"])
with open(STATE_OUT, "w", encoding="utf-8") as fh:
    json.dump(result, fh, ensure_ascii=False, indent=2)

print(
    json.dumps(
        {k: result[k] for k in ("passed", "failed", "consoleErrorCount", "pageErrors")},
        ensure_ascii=False,
    )
)
sys.exit(0 if result["failed"] == 0 and result["consoleErrorCount"] == 0 else 1)
