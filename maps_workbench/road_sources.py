"""Inspect road sources before compiling a graph or registering an asset."""

from __future__ import annotations

import json
import re
from itertools import pairwise
from math import isfinite
from pathlib import Path
from xml.etree import ElementTree as ET

import networkx as nx
from mpcs.core.Domain import GeoPoint
from mpcs.core.RoadArtifact import _read_manifest
from mpcs.utils.Economics import haversine_distance

from .coordinates import to_wgs84
from .source_tables import read_tables

NODE_FIELDS = {
    "node_id": ("node_id", "id", "node", "osmid", "nodeid", "节点编号"),
    "x": ("x", "longitude", "lon", "lng", "long", "经度"),
    "y": ("y", "latitude", "lat", "纬度"),
}
EDGE_FIELDS = {
    "name": ("name", "road_name", "street_name", "路名", "道路名称"),
    "name:zh": ("name:zh", "name_zh", "中文名"),
    "name:en": ("name:en", "name_en", "英文名"),
    "source": ("source", "from", "u", "start", "from_node", "start_node", "source_id", "起点"),
    "target": ("target", "to", "v", "end", "to_node", "end_node", "target_id", "终点"),
    "length_m": ("length_m", "length", "distance_m", "distance", "meters", "metres", "length_km", "距离"),
    "geometry": ("geometry", "geom", "wkt", "geometry_wkt", "shape_wkt"),
    "oneway": ("oneway", "one_way", "directed", "单向"),
}


def _guess(columns, fields):
    names = {str(c).strip().lower(): c for c in columns}
    return {field: names[alias] for field, aliases in fields.items()
            for alias in [next((a for a in aliases if a in names), None)] if alias}


def _graphml(path: Path):
    # OSMnx stores graph attributes either before the nodes or after the last edge.
    names = {"node": [], "edge": []}
    crs_key, crs, directed = None, "", False
    try:
        with path.open("rb") as stream:
            for event, element in ET.iterparse(stream, events=("start", "end")):
                tag = element.tag.split("}")[-1]
                if tag in ("node", "edge"):
                    break
                if event == "start" and tag == "key":
                    role, name = element.get("for"), element.get("attr.name")
                    if role == "graph" and name == "crs":
                        crs_key = element.get("id")
                    if role in names and name:
                        names[role].append(name)
                elif event == "start" and tag == "graph":
                    directed = element.get("edgedefault") == "directed"
                elif event == "end" and tag == "data" and element.get("key") == crs_key:
                    crs = element.text or ""
            if crs_key and not crs:
                stream.seek(max(0, path.stat().st_size - 65536))
                tail = stream.read().decode("utf-8", errors="ignore")
                match = re.search(r"""<data\s+key=["']""" + re.escape(crs_key) + r"""["']\s*>([^<]+)""", tail)
                if match:
                    crs = match[1]
    except ET.ParseError as exc:
        raise ValueError(f"{path.name}: invalid GraphML ({exc})") from exc
    mapping = {**_guess(names["node"], NODE_FIELDS), **_guess(names["edge"], EDGE_FIELDS)}
    mapping = {k: v for k, v in mapping.items()
               if k in ("x", "y", "length_m", "geometry", "name", "name:zh", "name:en")}
    return dict(node_fields=names["node"], edge_fields=names["edge"], mapping=mapping,
                directed=directed, crs=crs.strip().upper())


def road_paths(options):
    paths = [Path(s).expanduser().resolve() for s in options.get("paths", []) if s]
    if not paths or not all(p.exists() for p in paths):
        raise ValueError("Choose existing local road files or an MPCS compiled directory.")
    return paths


def detect_format(paths):
    if len(paths) == 2 and all(p.is_file() for p in paths):
        return "tables"
    if len(paths) != 1:
        raise ValueError("Choose a single road file or a pair of node and edge tables.")
    source = paths[0]
    if source.is_dir():
        if not (source / "manifest.json").is_file():
            raise ValueError("Choose a compiled MPCS directory containing manifest.json.")
        return "compiled"
    with source.open("rb") as stream:
        header = stream.read(4096).decode("utf-8-sig", errors="ignore").lstrip()
    if re.search(r"<(?:\w+:)?graphml\b", header):
        return "graphml"
    if re.search(r"<osm\b", header):
        return "legacy-chengdu-v1"
    if header.startswith("{"):
        return "geojson"
    return "tables"


def _features(path):
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if data.get("type") == "FeatureCollection":
        features = data.get("features")
    elif data.get("type") == "Feature":
        features = [data]
    else:
        features = [{"geometry": data}]
    if not features:
        raise ValueError("GeoJSON needs at least one road feature.")
    for i, feature in enumerate(features, 1):
        geometry = feature.get("geometry") if isinstance(feature, dict) else None
        if not isinstance(geometry, dict) or geometry.get("type") not in ("LineString", "MultiLineString"):
            raise ValueError(f"Feature {i}: expected LineString or MultiLineString.")
        if feature.get("properties") and not isinstance(feature["properties"], dict):
            raise ValueError(f"Feature {i}: expected a road properties object.")
    declared = data.get("crs") or {}
    crs = declared if isinstance(declared, str) else (declared.get("properties") or {}).get("name", "EPSG:4326")
    if crs.endswith("CRS84"):
        crs = "EPSG:4326"
    return features, crs


def _tables(paths, options):
    tables = read_tables(paths, {"format": "auto", "header": options.get("header")})
    if len(tables) != 2:
        raise ValueError("Provide one node table and one edge table, as two files or two worksheets.")
    node_index = options.get("node_table")
    if node_index is None:
        node_index = int("source" in _guess(tables[0].columns, EDGE_FIELDS)
                         or "x" in _guess(tables[1].columns, NODE_FIELDS))
    return tables[node_index], tables[1 - node_index], node_index


def inspect_network(options: dict) -> dict:
    paths = road_paths(options)
    kind = detect_format(paths)
    source = paths[0]
    info = {"mapping": {}, "node_fields": [], "edge_fields": [], "crs": "EPSG:4326", "warnings": []}
    if kind == "compiled":
        try:
            manifest = _read_manifest(source)
        except (OSError, TypeError, ValueError) as exc:
            raise ValueError(f"Invalid MPCS road manifest: {exc}") from exc
        info.update(directed=manifest.directed, node_count=manifest.node_count, arc_count=manifest.edge_count)
    elif kind == "graphml":
        info.update(_graphml(source))
        if not info["crs"]:
            info["warnings"].append("No CRS declared. Confirm the source CRS before compiling.")
    elif kind == "legacy-chengdu-v1":
        info.update(directed=False)
        info["warnings"].append("MPCS simplifies OSM streets and keeps the largest undirected component.")
    elif kind == "geojson":
        features, crs = _features(source)
        fields = sorted({key for f in features for key in (f.get("properties") or {})})
        mapping = {k: v for k, v in _guess(fields, EDGE_FIELDS).items()
                   if k in ("oneway", "length_m", "name", "name:zh", "name:en")}
        info.update(edge_fields=fields, crs=crs, directed="oneway" in mapping, mapping=mapping,
                    feature_count=len(features))
        info["warnings"].append("Lines join at shared vertices. Crossings without a shared vertex stay separate.")
    else:
        nodes, edges, node_index = _tables(paths, options)
        mapping = {**_guess(nodes.columns, NODE_FIELDS), **_guess(edges.columns, EDGE_FIELDS)}
        info.update(node_fields=nodes.columns, edge_fields=edges.columns, mapping=mapping,
                    directed="oneway" in mapping, node_table=nodes.name, edge_table=edges.name,
                    node_sample=nodes.example, edge_sample=edges.example)
        info["warnings"].append("Confirm the source CRS and how each edge row encodes direction.")
    settings = {"paths": [str(p) for p in paths], "format": kind, "crs": info["crs"] or "EPSG:4326",
                "mapping": info["mapping"], "directed": info["directed"],
                "length_unit": "km" if info["mapping"].get("length_m", "").lower().endswith("_km") else "m"}
    if kind == "tables":
        settings.update(node_table=node_index, header=options.get("header"))
    if kind in ("tables", "graphml"):
        settings["allow_straight_line"] = False
        info["requires_straight_line_confirmation"] = not (
            info["mapping"].get("length_m") or info["mapping"].get("geometry")
        )
    return {**info, "format": kind, "name": source.stem, "options": settings}


def _wkt_metres(text, crs, label):
    from shapely import from_wkt

    geometry = from_wkt(str(text), on_invalid="ignore")
    if geometry is None or geometry.geom_type != "LineString" or geometry.is_empty:
        raise ValueError(f"{label}: expected a WKT LINESTRING.")
    try:
        points = [GeoPoint(longitude_deg=x, latitude_deg=y)
                  for x, y in (to_wgs84(p[0], p[1], crs) for p in geometry.coords)]
    except ValueError as error:
        raise ValueError(f"{label}: invalid LINESTRING coordinates. {error}") from error
    return sum(haversine_distance(a, b, 6371008.8) for a, b in pairwise(points))


def road_lengths(graph, pairs, label, attributes, options, audit):
    """Keep a supplied weight, measure the polyline, or use explicitly approved endpoint estimates."""
    given = "length_m" in attributes
    if given:
        try:
            total = float(attributes["length_m"])
            if not isfinite(total) or total <= 0:
                raise ValueError
        except (ValueError, TypeError) as error:
            raise ValueError(f"{label}: length must be a positive distance.") from error
        total *= 1000 if options.get("length_unit") == "km" else 1
        if len(pairs) == 1:
            return [total]

    if not given and attributes.get("geometry"):
        distance = _wkt_metres(attributes["geometry"], options.get("crs") or "EPSG:4326", label)
        if distance <= 0:
            raise ValueError(f"{label}: LINESTRING must have positive length.")
        audit["geometry_lengths"] += 1
        return [distance]

    geometry = options.get("format") == "geojson"
    if not geometry and options.get("allow_straight_line") is not True:
        raise ValueError(f"{label}: map a positive length or a WKT LINESTRING, or explicitly allow "
                         "straight-line estimates (allow_straight_line=true).")

    def point(node):
        p = graph.nodes[node]
        return GeoPoint(longitude_deg=p["x"], latitude_deg=p["y"])

    lengths = [haversine_distance(point(u), point(v), 6371008.8) for u, v in pairs]
    if any(length <= 0 for length in lengths):
        raise ValueError(f"{label}: a zero-length segment needs a positive length.")
    if given:
        measured = sum(lengths)
        return [v / measured * total for v in lengths]
    audit["geometry_lengths" if geometry else "straight_line_lengths"] += len(pairs)
    return lengths


def _table_records(table, mapping, required, optional=()):
    fields = {key: mapping.get(key) for key in (*required, *optional) if mapping.get(key)}
    for field in required:
        if field not in fields:
            raise ValueError(f"{table.name}: map the {field} column.")
    if len(set(fields.values())) != len(fields):
        raise ValueError(f"{table.name}: use different source columns for each field.")
    indices = {k: table.columns.index(v) for k, v in fields.items()}
    for line, row in table.rows():
        if row is None:
            raise ValueError(f"{table.name}:{line}: inconsistent row width.")
        yield f"{table.name}:{line}", {k: row[i].strip() for k, i in indices.items()}


def _table_lines(graph, paths, options):
    nodes, edges, _ = _tables(paths, options)
    mapping = options["mapping"]
    for label, row in _table_records(nodes, mapping, ("node_id", "x", "y")):
        key = row["node_id"]
        if not key or key in graph:
            raise ValueError(f"{label}: missing or duplicate node ID {key}.")
        try:
            x, y = to_wgs84(row["x"], row["y"], options["crs"])
        except ValueError as exc:
            raise ValueError(f"{label}: {exc}") from exc
        graph.add_node(key, x=x, y=y)
    for label, row in _table_records(edges, mapping, ("source", "target"),
                                     ("length_m", "geometry", "oneway", "name", "name:zh", "name:en")):
        for key in (row["source"], row["target"]):
            if key not in graph:
                raise ValueError(f"{label}: unknown road node {key}.")
        yield label, [(row["source"], row["target"])], row


def _geojson_lines(graph, path, options):
    vertices = {}
    features, _ = _features(path)
    for i, feature in enumerate(features, 1):
        label = f"{path.name}: feature {i}"
        props = feature.get("properties") or {}
        shape = feature["geometry"]
        lines = shape.get("coordinates") or []
        if shape["type"] == "LineString":
            lines = [lines]
        pairs = []
        for line in lines:
            ids = []
            for position in line:
                if not isinstance(position, list) or len(position) < 2:
                    raise ValueError(f"{label}: expected coordinate pairs.")
                x, y = to_wgs84(position[0], position[1], options["crs"])
                node = vertices.setdefault((x, y), str(len(vertices)))
                if not ids or ids[-1] != node:
                    graph.add_node(node, x=x, y=y)
                    ids.append(node)
            if len(ids) < 2:
                raise ValueError(f"{label}: a road needs two distinct vertices.")
            pairs.extend(zip(ids, ids[1:]))
        if not pairs:
            raise ValueError(f"{label}: missing line coordinates.")
        yield label, pairs, {k: props.get(v) for k, v in options["mapping"].items()}


def line_graph(paths, options):
    """Expand each line into routable segments with metre weights and explicit directions."""
    directed = options.get("directed", False) or bool(options["mapping"].get("oneway"))
    graph = nx.MultiDiGraph() if directed else nx.MultiGraph()
    records = (_geojson_lines(graph, paths[0], options) if options["format"] == "geojson"
               else _table_lines(graph, paths, options))
    audit = {"geometry_lengths": 0, "straight_line_lengths": 0}

    for label, pairs, attributes in records:
        direction = str(attributes.get("oneway", directed) or "").lower()
        if direction in ("-1", "reverse"):
            pairs = [(v, u) for u, v in pairs]
        elif direction not in ("", "no", "0", "false", "yes", "1", "true"):
            raise ValueError(f"{label}: unsupported one-way value {direction}.")
        lengths = road_lengths(graph, pairs, label, attributes, options, audit)
        for (u, v), distance in zip(pairs, lengths):
            graph.add_edge(u, v, length_m=distance,
                           **{k: attributes[k] for k in ("name", "name:zh", "name:en") if attributes.get(k)})
            if directed and direction in ("", "no", "0", "false"):
                graph.add_edge(v, u, length_m=distance)
    return graph, audit
