"""Short H11 browser acceptance against an isolated workbench containing a completed study."""

import argparse
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlencode
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright


def reopen_finding(browser, url, run, view):
    page = browser.new_page()
    page.context.grant_permissions(["clipboard-read", "clipboard-write"])
    saved = url + "#runs/" + run + "/profit?view=" + view["id"]
    page.goto(saved)
    until = page.locator(".op-filters select").nth(1)
    expect(until).to_have_value("33220")
    until.select_option("33540")
    expect(page.locator(".ledger-lens")).to_contain_text("95.1668")
    page.locator(".research-strip button").click()
    row = page.locator(".finding").filter(has_text=view["title"]).first
    row.get_by_role("button", name="Copy view link").click()
    expect(row.get_by_role("button", name="Link copied")).to_be_visible()
    link = page.evaluate("navigator.clipboard.readText()")
    assert link == saved, link
    row.get_by_role("button", name="Reopen").click()
    expect(until).to_have_value("33220")
    expect(page.locator(".ledger-lens")).to_contain_text("68.8463")
    page.close()
    return link


def check(page, url, run):
    page.goto(url + "#runs/" + run + "/analysis")
    # P1 #01 arrives two seconds after B14 opens. It is visible at the end of that batch.
    page.get_by_label("Trace a cell").select_option(index=1)
    page.locator(".an-drill").last.locator("button").first.click()
    expect(page.locator(".sim-map")).to_contain_text("P1 #01")
    expect(page.locator(".sim-method")).to_contain_text("Batch 14")
    page.go_back()
    selector = page.locator(".an-filter select")
    for index, value in enumerate(("P1", "32600", "33220")):
        selector.nth(index).select_option(value)
    page.get_by_role("button", name="Explain OP gap", exact=True).first.click()
    lens = page.locator(".ledger-lens")
    for amount in ("68.8463", "58.9370", "-9.9093"):
        expect(lens).to_contain_text(amount)
    expect(page.locator(".op-filters select").nth(2)).to_have_value("P1")
    lens.locator(".lens-item").filter(has_text="#07").locator("button").first.click()
    trace = page.locator(".order-trace")
    expect(trace).to_contain_text("B57")
    expect(trace).to_contain_text("B76")
    page.locator(".research-strip button").click()
    page.get_by_placeholder("e.g. First shared-pool disagreement").fill("H11 · P1 #07 · B11–41")
    with page.expect_response(lambda r: r.url.endswith("/views") and r.request.method == "POST") as response:
        page.get_by_role("button", name="Save evidence").click()
    view = response.value.json()
    window = {"platform": "P1", "start_s": 32600, "end_s": 33220}
    assert view["scope"]["filters"] == window
    package = page.request.get(url + "api/views/" + view["id"] + "/package.zip")
    assert package.ok, package.status
    with ZipFile(io.BytesIO(package.body())) as archive:
        reads = json.loads(archive.read("queries.json"))
        assert reads["ledger_window"] == window
        assert all(q["matched"] for q in reads["queries"])
    link = reopen_finding(page.context.browser, url, run, view)
    second = page.context.browser.new_page(viewport={"width": 1920, "height": 1080})
    second.add_init_script("localStorage.setItem('maps.language','zh')")
    second.goto(link)
    expect(second.locator("html")).to_have_attribute("lang", "zh-CN")
    expect(second.locator(".ledger-lens")).to_contain_text("-9.9093")
    expect(second.locator(".order-journey")).to_contain_text("B76")
    with TemporaryDirectory() as directory, ZipFile(io.BytesIO(package.body())) as archive:
        archive.extractall(directory)
        second.context.set_offline(True)
        second.goto((Path(directory) / "index.html").as_uri())
        second.locator('a[href="ledger.html"]').first.click()
        expect(second.locator("body")).to_contain_text("9.9093")
        assert second.locator("svg").count() > 0
        second.close()
    page.keyboard.press("Escape")
    trace.locator("button").filter(has_text="B57").first.click()
    expect(page.locator(".ledger-chip.is-outside")).to_be_visible()
    page.get_by_role("button", name="Extend window").click()
    expect(page.locator(".ledger-chip")).to_contain_text("09:19:00")
    page.get_by_role("button", name="Undo", exact=True).click()
    page.get_by_role("button", name="Back to B41").click()
    expect(page.locator(".sim-method")).to_contain_text("Batch 41")
    page.get_by_role("button", name="Compare reads").click()
    limits = page.locator(".query-dialog select")
    expect(limits.last).to_be_visible()
    assert limits.evaluate_all("(es) => es.map(el => el.value).slice(-3)") == ["P1", "32600", "33220"]
    with page.expect_response(lambda r: "/trajectory/compare?" in r.url, timeout=30000) as result:
        page.get_by_role("button", name="Run comparison").click()
    results = result.value.json()["queries"]
    assert len(results) == 9 and all(q["matched"] and q["same_diagnostics"] for q in results)
    assert results[0]["answer"]["frames"] == 9
    assert round(next(iter(results[-1]["answer"].values()))["gap"], 4) == -9.9093
    expect(page.locator(".query-dialog section")).to_have_count(9)
    page.keyboard.press("Escape")
    page.get_by_label("Comparison pair").select_option(label="Greedy / MRA")
    page.get_by_role("button", name="Decision timeline", exact=True).click()
    tracks = page.locator(".decision-track-list")
    expect(tracks).to_contain_text("B15")
    expect(tracks).to_contain_text("B34")
    page.keyboard.press("Escape")
    assert page.evaluate("document.body.scrollWidth <= innerWidth")
    page.reload()
    expect(page.locator(".ledger-chip")).to_contain_text("P1")
    print("H11 saved finding", view["id"])


def verify_trials(page, url, run, file):
    checks = json.loads(file.read_text(encoding="utf-8"))
    for pair in checks["pairs"]:
        first, peer = pair["references"]
        params = urlencode(dict(probe=first["probe_id"], peer=peer["probe_id"], platform="P1",
                                batch=pair["batch"], parcel=pair["parcel_id"]))
        page.goto(url + "#runs/" + run + "/probe?" + params)
        table = page.locator(".probe-history .probe-methods")
        expect(table).to_contain_text("Greedy history")
        expect(table.locator("tbody tr").first).to_contain_text("LOCAL")
        expect(table.locator("tbody tr").last).to_contain_text("RELEASE")
        expect(table.locator(".history-original")).to_have_count(2)
    branch = checks["branch"]
    page.goto(url + "#runs/" + run + "/probe?branch=" + branch["id"])
    page.get_by_role("link", name="Check branch ledger").click()
    with page.expect_response(lambda r: "/trajectory/compare?" in r.url) as result:
        page.get_by_role("button", name="Run comparison").click()
    query, = result.value.json()["queries"]
    assert query["matched"]
    answer = query["answer"][run]
    assert answer["branch"] == branch["id"]
    assert abs(answer["profit"] - branch["summary"]["branch"]["delta"]) < 1e-8
    print("Reopened both pairs and verified the branch ledger", branch["id"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", help="Greedy run ID in an H11 acceptance workspace")
    parser.add_argument("--url", default="http://127.0.0.1:8060/")
    parser.add_argument("--channel", help="Installed Chromium browser, e.g. msedge")
    parser.add_argument("--checks", type=Path, help="Result from verify_haikou.py for this experiment")
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page.set_default_timeout(10000)
        check(page, args.url.rstrip("/") + "/", args.run)
        if args.checks:
            verify_trials(page, args.url.rstrip("/") + "/", args.run, args.checks)
        browser.close()
