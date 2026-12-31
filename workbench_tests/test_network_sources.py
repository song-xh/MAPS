import json
from pathlib import Path

import pytest
import pyarrow as pa
import pyarrow.parquet as pq
from fastapi.testclient import TestClient
from openpyxl import Workbook

from maps_workbench.api import app
from mpcs.core.RoadArtifact import load_road_network_artifact


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("MAPS_HOME", str(tmp_path))
    with TestClient(app) as c:
        yield c


def inspect(client, *paths):
    reply = client.post("/api/imports/networks/inspect", json={"paths": list(map(str, paths))})
    assert reply.status_code == 200, reply.text
    return reply.json()


def preview(client, report, **options):
    reply = client.post("/api/imports/networks/preview", json={**report["options"], **options})
    assert reply.status_code == 200, reply.text
    return reply.json()


def test_discover_string_fields_with_trailing_crs_and_preserve_graph_direction(client, tmp_path):
    sample = Path(__file__).parents[1] / "maps_workbench/sample/network.graphml"
    graph = tmp_path / "roads.xml"
    graph.write_text(sample.read_text().replace('attr.type="double"', 'attr.type="string"')
                     .replace('attr.name="x"', 'attr.name="longitude"')
                     .replace('<data key="c">EPSG:4326</data>', '')
                     .replace("</graph>", '<data key="c">epsg:4326</data></graph>'))
    info = inspect(client, graph)
    assert info["format"] == "graphml" and info["crs"] == "EPSG:4326"
    assert info["mapping"]["x"] == "longitude" and info["mapping"]["length_m"] == "length"
    assert info["directed"] and "longitude" in info["node_fields"]
    assert not (tmp_path / "assets").exists()
    road = preview(client, info)
    assert road["node_count"] == 9 and road["directed"]
    assert inspect(client, road["path"])["format"] == "compiled"
    with load_road_network_artifact(Path(road["path"]), source_cache_size=1) as graph:
        assert graph.shortest_distance_m("a", "b") == 225
        assert graph.shortest_distance_m("b", "a") > 225


def test_recommend_by_coverage_preserve_selection_and_do_not_compile_presets(client, tmp_path):
    route = "/api/imports/network-candidates"
    orders = {"points": [[103.84, 1.292], [103.842, 1.292]], "max_distance_m": 100}
    assert client.post(route, json=orders).json()["recommended"] is None
    sample = client.post("/api/sample").json()
    key = sample["network"]
    result = client.post(route, json=orders).json()
    assert result["recommended"] == key
    best = result["candidates"][0]
    assert best["id"] == key and best["method"] == "nearest" and best["coverage"] == 1
    assert best["median_distance_m"] == 0
    sparse_outliers = {"points": orders["points"] * 50 + [[105, 2]]}
    near = client.post(route, json=sparse_outliers).json()
    assert near["recommended"] == key and near["warnings"]
    assert near["candidates"][0]["matched"] == 100
    assert client.post(route, json={"node_ids": ["a", "b"]}).json()["recommended"] == key
    assert not (tmp_path / "builtins/networks").exists()
    choice = client.post(route, json={**orders, "network": "synthetic"}).json()
    assert choice["selected"] == "synthetic" and choice["warnings"]
    assert not (tmp_path / "builtins/networks/chengdu/network").exists()
    source = client.get(f"/api/networks/{key}").json()["path"]
    another = preview(client, inspect(client, source), name="A second city")
    client.post(f"/api/imports/{another['id']}/confirm").raise_for_status()
    ambiguous = client.post(route, json=orders).json()
    assert ambiguous["recommended"] is None and ambiguous["warnings"]
    assert client.post(route, json=sparse_outliers).json()["recommended"] is None


def test_mixed_locations_require_both_node_and_coordinate_coverage(client):
    route = "/api/imports/network-candidates"
    key = client.post("/api/sample").json()["network"]
    local = [103.84, 1.292]
    sample = {"node_ids": ["a"] * 99, "points": [[-74.01, 40.71]]}
    result = client.post(route, json=sample).raise_for_status().json()
    assert result["recommended"] is None and result["warnings"]
    best = result["candidates"][0]
    assert best["method"] == "mixed" and best["coverage"] == 0.99
    assert best["matched_nodes"] == 99 and best["matched_points"] == 0
    assert result["sampled"] == {"node_ids": 99, "points": 1}
    reverse = {"node_ids": ["missing"], "points": [local] * 500, "network": key}
    result = client.post(route, json=reverse).raise_for_status().json()
    assert result["recommended"] is None and result["selected"] == key and result["warnings"]
    assert result["sampled"] == {"node_ids": 1, "points": 399}
    result = client.post(route, json={"node_ids": ["a", "b"], "points": [local]}).json()
    assert result["recommended"] == key and result["candidates"][0]["matched"] == 3


def test_geojson_joins_lines_at_shared_vertices_and_obeys_oneway(client, tmp_path):
    path = tmp_path / "streets.json"
    a, b, c = [103.84, 1.292], [103.842, 1.292], [103.842, 1.29]
    path.write_text(json.dumps({"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"oneway": "yes"},
         "geometry": {"type": "LineString", "coordinates": [a, b]}},
        {"type": "Feature", "properties": {"oneway": "yes"},
         "geometry": {"type": "MultiLineString", "coordinates": [[b, c], [c, a]]}},
    ]}))
    info = inspect(client, path)
    assert info["format"] == "geojson" and info["mapping"]["oneway"] == "oneway"
    road = preview(client, info)
    assert road["node_count"] == road["arc_count"] == 3 and road["directed"]
    assert road["stats"]["generated_lengths"] == 3
    with load_road_network_artifact(Path(road["path"]), source_cache_size=1) as graph:
        ids = {(n["x"], n["y"]): n["node_id"] for n in road["preview"]}
        start, end = ids[tuple(a)], ids[tuple(b)]
        assert 220 < graph.shortest_distance_m(start, end) < 225
        assert graph.shortest_distance_m(end, start) > 450


def test_pair_reversed_tables_transform_crs_and_report_unknown_endpoint(client, tmp_path):
    nodes, edges = tmp_path / "nodes.csv", tmp_path / "edges.csv"
    nodes.write_text("id,x,y\n001,0,0\n002,111319.49,0\n")
    edges.write_text("u,v,length_km,one_way\n001,002,105.4,no\n")
    info = inspect(client, edges, nodes)
    assert info["format"] == "tables" and info["mapping"]["source"] == "u"
    assert info["options"]["length_unit"] == "km"
    road = preview(client, info, crs="EPSG:3857")
    assert road["bounds"][2] == pytest.approx(1)
    assert road["source_crs"] == "EPSG:3857"
    with load_road_network_artifact(Path(road["path"]), source_cache_size=1) as graph:
        assert graph.shortest_distance_m("002", "001") == 105400
    edges.write_text("u,v,length_km,one_way\n001,003,105.4,no\n")
    error = client.post("/api/imports/networks/preview", json={**info["options"], "crs": "EPSG:3857"})
    assert error.status_code == 422 and "edges.csv:2" in error.text and "003" in error.text


@pytest.mark.parametrize("paired_files", [True, False])
def test_node_and_edge_tables_reuse_excel_and_parquet_readers(client, tmp_path, paired_files):
    book = Workbook()
    nodes = book.active
    nodes.title = "Junctions"
    nodes.append(["osmid", "lon", "lat"])
    nodes.append(["A", -73.99, 40.72])
    nodes.append(["B", -73.98, 40.72])
    paths = [tmp_path / "road.xlsx"]
    if paired_files:
        paths.append(tmp_path / "connections.parquet")
        pq.write_table(pa.table({"from": ["A"], "to": ["B"]}), paths[-1])
    else:
        edges = book.create_sheet("Connections")
        edges.append(["from", "to"])
        edges.append(["A", "B"])
    book.save(paths[0])
    info = inspect(client, *paths)
    assert info["mapping"]["node_id"] == "osmid" and info["mapping"]["target"] == "to"
    rejected = client.post("/api/imports/networks/preview", json=info["options"])
    assert rejected.status_code == 422 and "straight-line" in rejected.text
    road = preview(client, info, source="Field survey", description="Two junctions", allow_straight_line=True)
    assert road["stats"]["generated_lengths"] == 1 and road["arc_count"] == 2
    assert road["stats"]["straight_line_lengths"] == 1
    assert road["source"] == "Field survey" and road["description"] == "Two junctions"


@pytest.mark.parametrize("kind", ["tables", "graphml"])
def test_wkt_length_precedes_endpoint_estimation_and_rejects_bad_length(client, tmp_path, kind):
    shape = "LINESTRING (0 0, 0.01 0.01, 0.02 0)"

    def source(attributes):
        if kind == "tables":
            import csv
            nodes, edges = tmp_path / "nodes.csv", tmp_path / "edges.csv"
            nodes.write_text("id,x,y\na,0,0\nb,0.02,0\n")
            with edges.open("w", newline="") as stream:
                writer = csv.writer(stream)
                writer.writerow(["u", "v", *attributes])
                writer.writerow(["a", "b", *attributes.values()])
            return inspect(client, nodes, edges)
        import networkx as nx
        graph = nx.Graph(crs="EPSG:4326")
        graph.add_node("a", x=0.0, y=0.0)
        graph.add_node("b", x=0.02, y=0.0)
        graph.add_edge("a", "b", **attributes)
        path = tmp_path / "road.graphml"
        nx.write_graphml(graph, path)
        return inspect(client, path)

    info = source({"wkt": shape})
    assert info["mapping"]["geometry"] == "wkt"
    road = preview(client, info)
    assert road["stats"]["generated_lengths"] == road["stats"]["geometry_lengths"] == 1
    with load_road_network_artifact(Path(road["path"]), source_cache_size=1) as network:
        assert 3140 < network.shortest_distance_m("a", "b") < 3150
    for attributes, reason in [({"wkt": shape, "length": -1}, "positive"), ({"wkt": "bad"}, "LINESTRING")]:
        options = source(attributes)["options"]
        rejected = client.post("/api/imports/networks/preview", json={**options, "allow_straight_line": True})
        assert rejected.status_code == 422 and reason in rejected.text
    bare = source({})
    rejected = client.post("/api/imports/networks/preview", json=bare["options"])
    assert rejected.status_code == 422 and "straight-line" in rejected.text
    road = preview(client, bare, allow_straight_line=True)
    assert road["stats"]["straight_line_lengths"] == 1


def test_native_osm_without_extension_and_truncated_xml(client, tmp_path):
    source = tmp_path / "city"
    source.write_text(
        '<osm version="0.6"><node id="1" lat="30.7" lon="104"/>'
        '<node id="2" lat="30.7" lon="104.001"/>'
        '<way id="w"><nd ref="1"/><nd ref="2"/><tag k="highway" v="primary"/></way></osm>'
    )
    info = inspect(client, source)
    assert info["format"] == "legacy-chengdu-v1"
    road = preview(client, info)
    assert road["arc_count"] == 2 and not road["directed"]
    source.write_text('<osm version="0.6">')
    error = client.post("/api/imports/networks/preview", json=info["options"])
    assert error.status_code == 422 and "city" in error.text
