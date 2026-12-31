"""Import distance-weighted roads into the MPCS memory-mapped routing format."""

from __future__ import annotations

from dataclasses import replace
from math import isfinite
from pathlib import Path
from xml.etree.ElementTree import ParseError

import networkx as nx
import numpy as np
from scipy.sparse.csgraph import connected_components

from mpcs.core.RoadArtifact import (
    RoadArtifactManifest,
    _read_manifest,
    _write_artifact,
    compile_road_artifact,
    load_road_network_artifact,
    road_artifact_fingerprint,
)
from mpcs.core.RoadNetwork import RoadNetwork


def bounds(points: np.ndarray) -> list[float]:
    return [*points.min(axis=0).tolist(), *points.max(axis=0).tolist()]


def preview_indices(count: int, limit: int) -> np.ndarray:
    return np.linspace(0, count - 1, min(count, limit), dtype=int)


def _read_graphml(source: Path, options: dict) -> tuple[RoadNetwork, RoadArtifactManifest]:
    try:
        graph = nx.read_graphml(source)
    except (ParseError, nx.NetworkXError, KeyError) as error:
        raise ValueError(f"{source.name}: invalid GraphML ({error})") from error
    crs = str(graph.graph.get("crs") or options.get("crs", "")).upper()
    if crs != "EPSG:4326":
        raise ValueError("GraphML needs EPSG:4326 coordinates. Set the CRS if the file omits it.")
    mapping = options.get("mapping", {})
    x, y = (mapping.get(key, key) for key in ("x", "y"))
    for node, attrs in graph.nodes(data=True):
        try:
            lon, lat = float(attrs[x]), float(attrs[y])
            if not (-180 <= lon <= 180 and -90 <= lat <= 90):
                raise ValueError
            attrs.update(x=lon, y=lat)
        except (KeyError, ValueError, TypeError) as error:
            raise ValueError(f"Node {node}: invalid longitude/latitude in {x}, {y}") from error
    for start, end, attrs in graph.edges(data=True):
        field = mapping.get("length_m", "length_m" if "length_m" in attrs else "length")
        try:
            distance = float(attrs[field])
            if not isfinite(distance) or distance <= 0:
                raise ValueError
            attrs["length_m"] = distance
        except (KeyError, ValueError, TypeError) as error:
            raise ValueError(f"Edge {start} to {end}: {field} must be a positive distance in metres") from error
    road = RoadNetwork(graph, source_cache_size=1)
    parser = "graphml-distance-v1"
    stat = source.stat()
    manifest = RoadArtifactManifest(
        fingerprint=road_artifact_fingerprint(source, parser),
        source_path=str(source),
        source_size=stat.st_size,
        source_mtime_ns=stat.st_mtime_ns,
        parser_version=parser,
        directed=road.graph_is_directed,
        node_count=len(road.node_ids),
        edge_count=road.edge_count,
        audit={"source_edges": graph.number_of_edges(), "source_nodes": len(graph)},
    )
    return road, manifest


def import_network(options: dict, directory: Path) -> dict:
    """Retain the largest mutually reachable component for station round trips."""
    if len(options.get("paths", [])) != 1:
        raise ValueError("Select one GraphML file or compiled road directory")
    source = Path(options["paths"][0]).resolve()
    kind = options["format"]
    if str(options.get("crs") or "EPSG:4326").upper() != "EPSG:4326":
        raise ValueError("Road CRS must be EPSG:4326. Convert projected coordinates before import.")
    if kind == "graphml":
        road, manifest = _read_graphml(source, options)
    elif kind == "compiled":
        manifest = _read_manifest(source)
        road = load_road_network_artifact(source, source_cache_size=1)
    else:
        raise ValueError("Network format must be graphml or compiled")
    return _store_network(road, manifest, directory.resolve() / "network", kind)


def _store_network(road: RoadNetwork, manifest: RoadArtifactManifest, output: Path, kind: str) -> dict:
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
        if kind == "graphml":
            stats["source_edges"] = manifest.audit["source_edges"]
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
        return _report(output, kind, manifest, ids, coords, csr, stats, warnings)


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

    manifest = compile_road_artifact(Path(item["source_path"]), output, parser_version=kind)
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
        return _report(output, kind, manifest, road.node_ids, road._coordinates, road._directed_csr, stats,
                       ["MPCS uses the largest connected component of the simplified undirected network."])
