"""Import distance-weighted roads into the MPCS memory-mapped routing format."""

from __future__ import annotations

import json
from dataclasses import replace
from math import isfinite
from pathlib import Path
from xml.etree.ElementTree import ParseError
from xml.sax import SAXParseException

import networkx as nx
import numpy as np
from scipy.sparse.csgraph import connected_components

from maps_demo.road_names import MapNames, NAMES_FILE, native_names, stored_names
from mpcs.core.Domain import GeoPoint
from mpcs.core.RoadArtifact import (
    RoadArtifactManifest,
    _read_manifest,
    _write_artifact,
    compile_road_artifact,
    load_road_network_artifact,
    road_artifact_fingerprint,
)
from mpcs.core.RoadNetwork import RoadNetwork
from mpcs.utils.Economics import haversine_distance
from .coordinates import to_wgs84
from .road_sources import EDGE_FIELDS, inspect_network, line_graph, road_lengths, road_paths


def bounds(points: np.ndarray) -> list[float]:
    return [*points.min(axis=0).tolist(), *points.max(axis=0).tolist()]


def preview_indices(count: int, limit: int) -> np.ndarray:
    return np.linspace(0, count - 1, min(count, limit), dtype=int)


# Extents of the bundled operating graphs. Use the actual graph once it has been compiled.
_PRESET_EXTENTS = {
    "synthetic": [104, 30.7, 104.001, 30.7],
    "chengdu": [103.6230238, 30.2452138, 104.5369248, 31.113566],
    "shanghai": [120.8576024, 30.6974858, 121.972304, 31.8572955],
    "new_york": [-74.2549337, 40.4983853, -73.7004728, 40.9126478],
}


def network_candidates(root: Path, options: dict) -> dict:
    """Compare a bounded sample against available networks without compiling the catalog."""
    from .assets import list_assets, network_detail

    selected = options.get("network")
    nodes = [str(n).strip() for n in options.get("node_ids", []) if n is not None and str(n).strip()]
    coords = options.get("points", [])
    if not nodes and not coords:
        return {"candidates": [], "selected": selected, "recommended": None,
                "warnings": ["Map coordinates or road node IDs to compare networks."]}
    radius = float(options.get("max_distance_m", 1000))
    if not isfinite(radius) or radius <= 0:
        raise ValueError("The matching distance must be a positive number of metres.")
    # Reserve half the sample for each type and use any spare capacity for the other.
    nodes = [nodes[i] for i in preview_indices(len(nodes), max(200, 400 - len(coords)))]
    points = []
    for i in preview_indices(len(coords), 400 - len(nodes)):
        x, y = coords[i]
        lon, lat = to_wgs84(x, y, options.get("crs") or "EPSG:4326")
        points.append(GeoPoint(longitude_deg=lon, latitude_deg=lat))
    total = len(nodes) + len(points)
    candidates, warnings = [], []
    for item in list_assets(root, "networks"):
        if not item["available"]:
            continue
        key = item["id"]
        compiled = (Path(item["path"]) / "manifest.json").is_file()
        if key == selected and not compiled:
            item = network_detail(root, key)
            compiled = True
        extent = item.get("bounds") or _PRESET_EXTENTS.get(key)
        if not compiled and nodes:
            continue
        result = {k: item[k] for k in ("id", "name", "version", "builtin")}
        matched_nodes = matched_points = 0
        if compiled:
            with load_road_network_artifact(Path(item["path"]), source_cache_size=1) as road:
                if nodes:
                    matched_nodes = sum(n in road.node_id_set for n in nodes)
                    result["method"] = "node_ids"
                if points:
                    distances = [haversine_distance(p, road.location(n), 6371008.8)
                                 for p, n in zip(points, road.nearest_node_ids(points))]
                    matched_points = sum(d <= radius for d in distances)
                    result.update(method="mixed" if nodes else "nearest",
                                  median_distance_m=round(float(np.median(distances)), 2))
        else:
            west, south, east, north = extent
            matched_points = sum(west <= p.longitude_deg <= east and south <= p.latitude_deg <= north for p in points)
            result["method"] = "bounds"
        matched = matched_nodes + matched_points
        candidates.append({**result, "bounds": extent, "matched": matched, "total": total,
                           "matched_points": matched_points, "matched_nodes": matched_nodes,
                           "coverage": matched / total})
    candidates.sort(key=lambda c: (-c["matched"], c["method"] == "bounds", c.get("median_distance_m", 0)))
    likely = [c for c in candidates if c["matched_points"] >= 0.90 * len(points)
              and c["matched_nodes"] >= 0.90 * len(nodes)]
    recommended = likely[0]["id"] if len(likely) == 1 else None
    if selected:
        choice = next((c for c in candidates if c["id"] == selected), None)
        if not choice:
            warnings.append("The selected network is unavailable.")
        elif choice["matched"] < choice["total"]:
            warnings.append("Some sample locations do not match the selected network.")
    elif len(likely) > 1:
        warnings.append("Several networks cover the sample. Choose the intended network and version.")
    elif not likely and nodes and points:
        warnings.append("No verified network covers at least 90% of both node IDs and coordinates. "
                        "Select a network to check it or review the sources.")
    elif not likely:
        warnings.append("No close sample match. Check the CRS or select a network to verify it.")
    elif likely[0]["coverage"] < 1:
        warnings.append(f"Only {likely[0]['matched']} of {total} sample locations match. "
                        "Confirm the network and check unmatched orders before importing.")
    return dict(candidates=candidates, recommended=recommended, selected=selected, warnings=warnings,
                sampled={"points": len(points), "node_ids": len(nodes)})


def _read_graphml(source: Path, options: dict):
    try:
        graph = nx.read_graphml(source)
    except (ParseError, nx.NetworkXError, KeyError) as error:
        raise ValueError(f"{source.name}: invalid GraphML ({error})") from error
    declared = str(graph.graph.get("crs") or "").strip().upper()
    crs = str(options.get("crs") or declared).strip().upper()
    if crs != "EPSG:4326" and not options.get("crs"):
        raise ValueError("GraphML needs EPSG:4326 coordinates. Confirm a source CRS for conversion.")
    if declared and declared != crs:
        raise ValueError(f"GraphML declares {declared}. Confirm the declared CRS for EPSG:4326 conversion.")
    mapping = options.get("mapping", {})
    x, y = (mapping.get(key, key) for key in ("x", "y"))
    if x == y:
        raise ValueError("Use different source fields for longitude and latitude.")
    for node, attrs in graph.nodes(data=True):
        try:
            lon, lat = to_wgs84(attrs[x], attrs[y], crs)
            attrs.update(x=lon, y=lat)
        except (KeyError, ValueError, TypeError) as error:
            raise ValueError(f"Node {node}: invalid longitude/latitude in {x}, {y}") from error
    audit = {"geometry_lengths": 0, "straight_line_lengths": 0}
    for start, end, attrs in graph.edges(data=True):
        fields = {}
        for key in ("length_m", "geometry"):
            name = mapping[key] if key in mapping else next((k for k in EDGE_FIELDS[key] if k in attrs), None)
            if name:
                fields[key] = attrs.get(name)
        attrs["length_m"], = road_lengths(graph, [(start, end)], f"Edge {start} to {end}", fields, options, audit)
    return graph, audit


def _routing_graph(source, graph, parser, **audit):
    road = RoadNetwork(graph, source_cache_size=1)
    stat = source.stat()
    audit["generated_lengths"] = audit["geometry_lengths"] + audit["straight_line_lengths"]
    manifest = RoadArtifactManifest(
        fingerprint=road_artifact_fingerprint(source, parser),
        source_path=str(source),
        source_size=stat.st_size,
        source_mtime_ns=stat.st_mtime_ns,
        parser_version=parser,
        directed=road.graph_is_directed,
        node_count=len(road.node_ids),
        edge_count=road.edge_count,
        audit={"source_edges": graph.number_of_edges(), "source_nodes": len(graph), **audit},
    )
    return road, manifest


def import_network(options: dict, directory: Path) -> dict:
    """Retain the largest mutually reachable component for station round trips."""
    if options.get("format", "auto") == "auto" or (
        options.get("format") in ("geojson", "tables") and "mapping" not in options
    ):
        detected = inspect_network(options)["options"]
        options = {**detected, **options, "format": detected["format"]}
    paths = road_paths(options)
    source = paths[0]
    kind = options["format"]
    if kind != "tables" and len(paths) != 1:
        raise ValueError("Select one GraphML file or compiled road directory")
    if kind in ("legacy-chengdu-v1", "osm-shanghai-v1"):
        return prepare_builtin({**options, "source_path": str(source),
                                "path": str(directory.resolve() / "network"), "format": kind})
    graph = None
    if kind in ("tables", "geojson", "graphml"):
        graph, audit = _read_graphml(source, options) if kind == "graphml" else line_graph(paths, options)
        road, manifest = _routing_graph(source, graph, f"{kind}-distance-v1", **audit)
    elif kind == "compiled":
        manifest = _read_manifest(source)
        road = load_road_network_artifact(source, source_cache_size=1)
    else:
        raise ValueError("Choose GraphML, OSM, GeoJSON, node and edge tables or an MPCS directory.")
    report = _store_network(road, manifest, directory.resolve() / "network", kind, graph, options)
    report.update(source_crs=options.get("crs") or "EPSG:4326", mapping=options.get("mapping", {}))
    if report["stats"].get("geometry_lengths"):
        report["warnings"].append(f"Measured {report['stats']['geometry_lengths']} lengths along road geometry.")
    if report["stats"].get("straight_line_lengths"):
        report["warnings"].append(f"Estimated {report['stats']['straight_line_lengths']} straight-line lengths "
                                  "between endpoints. These estimates may understate travel distance.")
    return report


def _store_network(road: RoadNetwork, manifest: RoadArtifactManifest, output: Path, kind: str,
                   graph=None, options=None) -> dict:
    with road:
        directed = road.graph_is_directed
        csr = road._directed_csr
        coords = road._coordinates
        ids = np.asarray(road.node_ids, dtype=np.str_)
        if (np.abs(coords) > [180, 90]).any():
            raise ValueError("Road longitude or latitude is outside the EPSG:4326 range")
        n_components, labels = connected_components(csr, directed=directed, connection="strong")
        keep = labels == np.bincount(labels).argmax()
        if keep.sum() < 2:
            raise ValueError("No two distinct road nodes are mutually reachable. Check edge directions.")
        isolated = int(np.count_nonzero((np.diff(csr.indptr) == 0) & (np.bincount(csr.indices, minlength=len(ids)) == 0)))
        warnings = []
        if n_components > 1:
            csr = csr[keep, :][:, keep]
            ids = ids[keep]
            coords = coords[keep]
            warnings.append(f"Excluded {manifest.node_count - len(ids)} nodes outside the largest "
                            f"{'strongly ' if directed else ''}connected component.")
        stats = {
            "input_nodes": manifest.node_count,
            "input_arcs": manifest.edge_count,
            "components": int(n_components),
            "isolated_nodes": isolated,
            "excluded_nodes": manifest.node_count - len(ids),
            "excluded_arcs": manifest.edge_count - int(csr.nnz),
            "retained_nodes": len(ids),
            "retained_arcs": int(csr.nnz),
        }
        if kind in ("graphml", "geojson", "tables"):
            stats.update(manifest.audit)
        output.mkdir(parents=True, exist_ok=True)
        _write_artifact(
            output,
            replace(manifest, node_count=len(ids), edge_count=int(csr.nnz),
                    audit={**manifest.audit, **stats}),
            node_ids=ids,
            coordinates=coords,
            csr_data=csr.data,
            csr_indices=csr.indices,
            csr_indptr=csr.indptr,
        )
        report = _report(output, kind, manifest, ids, coords, csr, stats, warnings)
        if options and options.get("map_names", True):
            paths = road_paths(options)
            if kind == "compiled":
                _save_names(report, stored_names(paths[0]))
            elif graph is not None:
                source = paths[1 - options.get("node_table", 0)] if kind == "tables" and len(paths) == 2 else paths[0]
                osm = "osmnx" in str(graph.graph.get("created_with", "")).lower()
                names = MapNames(ids, coords, source, options, osm)
                if kind != "graphml":
                    names.mapping = {}  # Line adapters already use the canonical field names.
                for left, right, fields in graph.edges(data=True):
                    names.street(left, right, fields)
                for _, fields in graph.nodes(data=True):
                    if "place" in fields:
                        names.place(fields["x"], fields["y"], fields)
                _save_names(report, names.data())
        return report


def _save_names(report, data):
    if not data.get("anchors"):
        return
    path = Path(report["path"]) / NAMES_FILE
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    report["map_names"] = {key: data[key] for key in ("source", "attribution", "languages")}
    report["map_names"]["count"] = len(data["anchors"])


def _report(output, kind, manifest, ids, coords, csr, stats, warnings) -> dict:
    arcs = preview_indices(csr.nnz, 1200)
    starts = np.searchsorted(csr.indptr, arcs, side="right") - 1
    segments = np.column_stack((coords[starts], coords[csr.indices[arcs]]))
    return {
        "path": str(output),
        "format": kind,
        "parser": manifest.parser_version,
        "crs": "EPSG:4326",
        "routing_cost": "distance_m",
        "directed": manifest.directed,
        "node_count": len(ids),
        "edge_count": int(csr.nnz) if manifest.directed else (int(csr.nnz) + int(np.count_nonzero(csr.diagonal()))) // 2,
        "arc_count": int(csr.nnz),
        "bounds": bounds(coords),
        "fields": ["node_id", "x", "y", "length_m"],
        "segments": segments.tolist(),
        "spatial_preview": coords[preview_indices(len(ids), 200)].tolist(),
        "preview": [
            {"node_id": str(node_id), "x": float(x), "y": float(y)}
            for node_id, (x, y) in zip(ids[:6], coords[:6])
        ],
        "warnings": warnings,
        "stats": stats,
    }


def prepare_builtin(item: dict) -> dict:
    """Expose MPCS preset roads to the external order matcher without changing their routing."""
    output = Path(item["path"])
    kind = item["format"]
    if kind == "Generated":
        from mpcs.data.Adapters import _synthetic_road_network
        from mpcs.experiments.Presets import dataset_preset

        road = _synthetic_road_network(dataset_preset("synthetic", output_root=output.parent))
        manifest = RoadArtifactManifest(
            fingerprint="synthetic-v1", source_path="synthetic", source_size=0, source_mtime_ns=0,
            parser_version="synthetic-v1", directed=road.graph_is_directed,
            node_count=len(road.node_ids), edge_count=road.edge_count, audit={},
        )
        return _store_network(road, manifest, output, kind)
    if kind == "graphml":
        return import_network({"format": kind, "paths": [item["source_path"]], "crs": item["crs"]}, output.parent)

    source = Path(item["source_path"])
    try:
        manifest = compile_road_artifact(source, output, parser_version=kind)
    except (SAXParseException, ParseError, nx.NetworkXError, KeyError) as exc:
        raise ValueError(f"{source.name}: invalid road XML ({exc})") from exc
    audit = dict(manifest.audit)
    with load_road_network_artifact(output, source_cache_size=1) as road:
        # Both native parsers normalize the raw streets to an undirected component.
        input_edges = (audit["built_edge_count"] if "built_edge_count" in audit else
                       audit["source_edge_count"] - audit["removed_self_loop_count"] - audit["collapsed_edge_count"])
        stats = {
            "audit": audit,
            "input_nodes": audit["source_node_count"],
            "input_arcs": 2 * input_edges,
            "components": audit["component_count"],
            "isolated_nodes": 0,
            "isolated_scope": "retained",
            "excluded_nodes": audit["source_node_count"] - manifest.node_count,
            "excluded_arcs": 2 * input_edges - manifest.edge_count,
            "retained_nodes": manifest.node_count,
            "retained_arcs": manifest.edge_count,
        }
        report = _report(output, kind, manifest, road.node_ids, road._coordinates, road._directed_csr, stats,
                         ["MPCS uses the largest connected component of the simplified undirected network."])
        if item.get("map_names", True):
            _save_names(report, native_names(road, source, kind, item))
        return report
