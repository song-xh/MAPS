"""Offline display names anchored to the retained roads or places in their extent."""

from __future__ import annotations

import json
from ast import literal_eval
from itertools import pairwise
from pathlib import Path
from xml.etree import ElementTree as ET

from mpcs.core.GraphUtils import _EXCLUDED_LEGACY_HIGHWAY_VALUES

NAMES_FILE = "map_names.json"
OSM_CREDIT = "© OpenStreetMap contributors · ODbL"
_MAJOR = {"motorway", "trunk", "primary", "secondary"}


def _text(value):
    text = str(value or "").strip()
    if text.startswith("[") and text.endswith("]"):
        # OSMnx serializes names merged along a simplified edge as a list.
        try:
            values = literal_eval(text)
        except (ValueError, SyntaxError):
            return text
        if isinstance(values, list):
            return " / ".join(dict.fromkeys(str(v) for v in values if v))
    return text


class MapNames:
    def __init__(self, ids, coords, source: Path, options: dict, osm=False):
        self.coords = coords
        self.nodes = {node: i for i, node in enumerate(ids)}
        self.west, self.south = coords.min(axis=0)
        self.east, self.north = coords.max(axis=0)
        self.anchors = []
        self.seen = set()
        self.languages = set()
        self.source = options.get("source") or source.name
        self.credit = options.get("attribution") or (OSM_CREDIT if osm else "")
        self.mapping = options.get("mapping", {})

    def _add(self, point, fields, kind):
        labels = {lang: text for lang, text in (
            ("name", _text(fields.get("name"))),
            ("zh", _text(fields.get("name:zh"))),
            ("en", _text(fields.get("name:en"))),
        ) if text}
        if not labels:
            return
        x, y = point
        self.languages.update("local" if key == "name" else key for key in labels)
        self.anchors.append({"point": [round(float(x), 7), round(float(y), 7)], "kind": kind, **labels})

    def street(self, left, right, fields):
        a, b = self.nodes.get(left), self.nodes.get(right)
        if a is None or b is None or a == b:
            return
        pair = min(a, b), max(a, b)
        if pair in self.seen:
            return
        data = {key: fields.get(self.mapping.get(key, key)) for key in ("name", "name:zh", "name:en")}
        if not any(data.values()):
            return
        self.seen.add(pair)
        kind = "major" if str(fields.get("highway")) in _MAJOR else "road"
        self._add((self.coords[a] + self.coords[b]) / 2, data, kind)

    def place(self, x, y, fields):
        if self.west <= x <= self.east and self.south <= y <= self.north:
            self._add((x, y), fields, "place")

    def data(self):
        return {"source": self.source, "attribution": self.credit,
                "languages": sorted(self.languages), "anchors": self.anchors}


def native_names(road, source, parser, options):
    """Read names that MPCS removes while simplifying a city preset."""
    names = MapNames(road.node_ids, road._coordinates, source, options, osm=True)
    osm = parser == "legacy-chengdu-v1"
    keys = {}
    for _, item in ET.iterparse(source):
        tag = item.tag.rsplit("}", 1)[-1]
        if tag == "key":
            keys[item.get("id")] = item.get("attr.name")
        elif osm and tag in ("node", "way"):
            fields = {child.get("k"): child.get("v") for child in item.findall("tag")}
            if tag == "node" and "place" in fields:
                names.place(float(item.get("lon")), float(item.get("lat")), fields)
            elif tag == "way" and "highway" in fields and fields["highway"] not in _EXCLUDED_LEGACY_HIGHWAY_VALUES:
                # MPCS collapses intermediate vertices between road junctions.
                refs = (nd.get("ref") for nd in item.findall("nd") if nd.get("ref") in names.nodes)
                for left, right in pairwise(refs):
                    names.street(left, right, fields)
        elif not osm and tag in ("node", "edge"):
            fields = {keys.get(child.get("key")): child.text for child in item}
            if tag == "edge":
                names.street(item.get("source"), item.get("target"), fields)
            elif "place" in fields:
                names.place(float(fields["x"]), float(fields["y"]), fields)
        if tag in ("node", "way", "edge", "relation"):
            item.clear()
    return names.data()


def stored_names(directory: Path) -> dict:
    path = directory / NAMES_FILE
    return json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}
