"""Import the full Haikou source and submit H11 through a new workbench's English UI."""

import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def click(page, name, timeout=30000):
    page.get_by_role("button", name=name, exact=True).click(timeout=timeout)


def confirm(page):
    with page.expect_response(lambda r: r.url.endswith("/confirm") and r.request.method == "POST") as reply:
        click(page, "Confirm import")
    assert reply.value.ok, reply.value.text()
    return reply.value.json()


def import_data(page, url, graph, orders):
    paths = [orders / f"order_201705{day:02d}" for day in range(1, 32)]
    page.goto(url + "#data", wait_until="networkidle")
    click(page, "Road networks")
    click(page, "Import network")
    page.locator("#network-import textarea").fill(str(graph))
    page.get_by_label("Asset name").fill("Haikou road network")
    click(page, "Validate & preview")
    expect(page.get_by_text("Review road network")).to_be_visible(timeout=90000)
    network = confirm(page)
    assert network["directed"] and network["node_count"] == 10321
    print("Network", network["id"], network.get("map_names"), file=sys.stderr, flush=True)

    click(page, "Import orders")
    page.get_by_label("Asset name").fill("Haikou · Full dataset 2017")
    page.get_by_placeholder("Provider or collection").fill("Haikou local trip records")
    page.get_by_label("Local directory or file paths", exact=True).fill("\n".join(map(str, paths)))
    click(page, "Inspect sources", timeout=600000)
    expect(page.locator(".oi-file-list > div")).to_have_count(31)
    click(page, "Map fields")
    fields = ["order_id", "arrival_time", "end_time", "longitude", "latitude", "destination_lon", "destination_lat"]
    for number, field in enumerate(fields, 1):
        selector = page.locator("#oi-" + field)
        if selector.input_value() != str(number):
            selector.select_option(str(number))
    zone = page.get_by_label("Time zone", exact=True)
    if zone.input_value() != "Asia/Shanghai":
        zone.fill("Asia/Shanghai")
    click(page, "Set adaptation")
    page.get_by_label("Deduplication").select_option("order_id", timeout=600000)
    for title in ("Parcel type", "Fare", "Capacity demand"):
        page.get_by_label(title + " rule").select_option("fill")
    expect(page.get_by_label("Pickup probability", exact=True)).to_have_value("70")
    expect(page.get_by_label("Generation seed")).to_have_value("42")
    click(page, "Choose network")
    page.get_by_label("Order coordinates", exact=True).fill("GCJ-02")
    expect(page.get_by_label("Road network", exact=True)).to_have_value(network["id"])
    expect(page.get_by_label("Snap distance (m)")).to_have_value("1000")
    click(page, "Validate & preview")
    print("Matching 31 order files", file=sys.stderr, flush=True)
    page.get_by_text("Validation complete", exact=True).wait_for(timeout=1200000)
    dataset = confirm(page)
    print("Dataset", dataset["id"], dataset["stats"], file=sys.stderr, flush=True)
    assert dataset["stats"]["raw_rows"] == 3526555
    return dataset


def select_dataset(page, url, dataset_id):
    with page.expect_response(lambda r: r.url.endswith("/api/datasets")) as response:
        page.goto(url + "#data", wait_until="networkidle")
    datasets = response.value.json()
    selected = next(i for i, d in enumerate(datasets) if d["id"] == dataset_id)
    page.locator(".asset-list button").nth(selected).click()
    expect(page.locator(".asset-details h2")).to_contain_text(datasets[selected]["name"])
    return datasets[selected]


def submit(page):
    click(page, "Use dataset")
    click(page, "Investigate a question")
    page.locator(".question-fields textarea").fill(
        "Can the same pickup lead to a different decision when we hold the history fixed?"
    )
    for name, value in {
        "Experiment name": "Haikou · Tracing a profit gap",
        "Comparison factor": "Platform policy and local matcher",
        "Primary metric": "Pool action and one-batch operating profit",
        "Observation scope": "All sampled pickups",
        "Controls": "Same decision time, workload, fleet, seed and reference prefix",
    }.items():
        page.get_by_label(name, exact=True).fill(value)
    click(page, "Continue")
    page.get_by_label("Evaluation scope").select_option("all_platform_evaluation")
    page.get_by_label("Order ownership", exact=True).select_option("weighted")
    page.get_by_label("Platforms", exact=True).select_option("2")
    page.get_by_label("Partition seed").fill("42")
    for p in ("P1", "P2"):
        page.get_by_label(p + " source", exact=True).select_option("2017-05-08")
    for p, share in (("P1", "60"), ("P2", "40")):
        page.get_by_label(p + " share (%)").fill(share)
    page.get_by_label("Frame interval (s)").select_option("20")
    for field, value in {
        "study-seeds": "11", "window_start": "09:00", "window_end": "09:20",
        "pickups_per_platform": "10", "dropoffs_per_platform": "2", "vehicles_per_platform": "5",
        "vehicle_capacity": "30", "speed_kmh": "36", "service_radius_km": "4",
        "deadline_s": "720", "sharing_rate": "0.3",
    }.items():
        page.locator("#" + field).fill(value)
    click(page, "Continue")
    for name in ("Greedy", "MRA", "ImpGTA", "RL-CAPA"):
        page.locator(".study-method").filter(has=page.get_by_text(name, exact=True)).get_by_role("checkbox").check()
    page.locator(".study-method .study-schema select").select_option("pool-random")
    click(page, "Continue")
    with page.expect_response(lambda r: r.url.endswith("/experiments") and r.request.method == "POST") as reply:
        click(page, "Run experiment")
    assert reply.value.ok, reply.value.text()
    exp = reply.value.json()
    assert exp["spec"]["algorithms"] == ["greedy", "mra", "impgta", "rl-capa"]
    assert exp["spec"]["seeds"] == [11]
    return exp


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--url", default="http://127.0.0.1:8060/")
    parser.add_argument("--dataset", help="Select this registered dataset instead of importing the source files")
    parser.add_argument("--channel", help="Installed Chromium browser, e.g. msedge")
    parser.add_argument("--orders", type=Path, default=Path("D:/Code/海口"))
    parser.add_argument("--graph", type=Path, default=Path("D:/Code/fairness/ADCTA/dataset/adcta3/haikou/haikou.graphml"))
    args = parser.parse_args()
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel=args.channel, headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        try:
            url = args.url.rstrip("/") + "/"
            dataset = (select_dataset(page, url, args.dataset) if args.dataset else
                       import_data(page, url, args.graph, args.orders))
            exp = submit(page)
            assert exp["spec"]["scenario"]["dataset"] == dataset["id"]
            print(json.dumps(exp))
        except Exception:
            print(page.locator("body").inner_text()[-1500:], file=sys.stderr)
            raise
        finally:
            browser.close()
