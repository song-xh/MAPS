from pathlib import Path
from types import SimpleNamespace

import networkx as nx
import pytest

from maps_demo.geography import prepared_geography
from maps_demo.road_names import NAMES_FILE, stored_names
from maps_workbench.road_sources import inspect_network
from maps_workbench.roads import import_network
from mpcs.core.RoadArtifact import load_road_network_artifact


def geography(report, source=None):
    path = Path(report["path"])
    config = SimpleNamespace(paths=SimpleNamespace(graph_path=source or path / "manifest.json"),
                             dataset=SimpleNamespace(road_parser=report["parser"]))
    with load_road_network_artifact(path, source_cache_size=1) as road:
        prepared = SimpleNamespace(road_network=road, station_index=SimpleNamespace(stations=[]),
                                   adapter_name="parcel_v2" if source else "external")
        return prepared_geography(prepared, config)


def test_mapped_streets_follow_retained_component_and_survive_compiled_import(tmp_path):
    source = tmp_path / "network.graphml"
    graph = nx.MultiDiGraph(crs="EPSG:4326")
    for i in range(3):
        graph.add_node(str(i), x=104 + i * .01, y=31)
    graph.add_edge("0", "1", length=1200, street_name="天府大道", name_en="Tianfu Ave", highway="primary")
    graph.add_edge("1", "0", length=1250, street_name="天府大道")
    graph.add_edge("1", "2", length=1250, street_name="Excluded")
    nx.write_graphml(graph, source)
    options = inspect_network({"paths": [source]})["options"]
    assert options["mapping"]["name"] == "street_name"
    report = import_network({**options, "source": "City survey", "attribution": "Survey office"}, tmp_path)
    assert report["map_names"] == dict(count=1, source="City survey", attribution="Survey office",
                                       languages=["en", "local"])
    layer = geography(report)
    assert layer["map_names"]["anchors"] == [
        {"kind": "major", "point": [104.005, 31.0], "name": "天府大道", "en": "Tianfu Ave"}
    ]
    compiled = import_network({"format": "compiled", "paths": [report["path"]]}, tmp_path / "copy")
    assert geography(compiled) == layer
    disabled = import_network({**options, "map_names": False}, tmp_path / "without")
    assert "map_names" not in geography(disabled)
    assert (Path(disabled["path"]) / "csr_data.npy").read_bytes() == (
        Path(report["path"]) / "csr_data.npy").read_bytes()
    (Path(report["path"]) / NAMES_FILE).unlink()
    assert "map_names" not in geography(report)


@pytest.mark.parametrize("parser", ["legacy-chengdu-v1", "osm-shanghai-v1"])
def test_city_preset_and_registered_network_use_same_names(tmp_path, parser):
    source = tmp_path / "city"
    if parser == "legacy-chengdu-v1":
        source.write_text(
            '<osm><node id="a" lat="31" lon="104"/><node id="b" lat="31" lon="104.01"/>'
            '<node id="c" lat="31" lon="104.02"/><node id="d" lat="31" lon="104.015">'
            '<tag k="place" v="town"/><tag k="name" v="西城"/><tag k="name:en" v="West"/></node>'
            '<node id="e" lat="34" lon="104"><tag k="place" v="city"/><tag k="name" v="Far"/></node>'
            '<way id="1"><nd ref="a"/><nd ref="b"/><nd ref="c"/><tag k="highway" v="primary"/>'
            '<tag k="name" v="长街"/></way></osm>', encoding="utf-8")
    else:
        graph = nx.Graph(crs="EPSG:4326")
        graph.add_node("a", x=104, y=31)
        graph.add_node("c", x=104.02, y=31)
        graph.add_edge("a", "c", length=2100, name="长街", highway="primary")
        nx.write_graphml(graph, source)
    report = import_network({"paths": [source], "format": parser}, tmp_path)
    anchors = stored_names(Path(report["path"]))["anchors"]
    assert anchors[-1] == {"point": [104.01, 31.0], "kind": "major", "name": "长街"}
    if parser == "legacy-chengdu-v1":
        assert len(anchors) == 2 and anchors[0]["en"] == "West"
    assert geography(report, source) == geography(report)
