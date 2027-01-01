"""Short H11 browser acceptance against an isolated workbench containing a completed study."""

import argparse
import io
import json
from zipfile import ZipFile

from playwright.sync_api import expect, sync_playwright


def check(page, url, run):
    page.goto(url + "#runs/" + run + "/analysis")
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
    page.keyboard.press("Escape")
    trace.locator("button").filter(has_text="B57").first.click()
    expect(page.locator(".ledger-chip.is-outside")).to_be_visible()
    page.get_by_role("button", name="Back to B41").click()
    expect(page.locator(".sim-method")).to_contain_text("Batch 41")
    page.get_by_role("button", name="Compare reads").click()
    limits = page.locator(".query-dialog select")
    expect(limits.last).to_be_visible()
    assert limits.evaluate_all("(es) => es.map(el => el.value).slice(-3)") == ["P1", "32600", "33220"]
    page.keyboard.press("Escape")
    page.reload()
    expect(page.locator(".ledger-chip")).to_contain_text("P1")
    print("H11 saved finding", view["id"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", help="Greedy run ID in an H11 acceptance workspace")
    parser.add_argument("--url", default="http://127.0.0.1:8060/")
    parser.add_argument("--channel", help="Installed Chromium browser, e.g. msedge")
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page.set_default_timeout(10000)
        check(page, args.url.rstrip("/") + "/", args.run)
        browser.close()
