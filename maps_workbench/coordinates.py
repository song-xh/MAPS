"""Convert order samples and road vertices into the MPCS longitude/latitude CRS."""

from functools import lru_cache

from mpcs.core.Domain import GeoPoint
from mpcs.core.TaskUtils import _gcj02_to_wgs84


@lru_cache(maxsize=32)
def _projector(crs):
    from pyproj import Transformer
    from pyproj.exceptions import ProjError

    try:
        return Transformer.from_crs(crs, "EPSG:4326", always_xy=True)
    except ProjError as exc:
        raise ValueError(f"Invalid coordinate reference system: {crs}") from exc


def to_wgs84(x: float, y: float, crs: str) -> tuple[float, float]:
    source = crs.strip().upper()
    try:
        x, y = float(x), float(y)
    except (TypeError, ValueError) as exc:
        raise ValueError("Invalid coordinate pair") from exc
    if source == "GCJ-02":
        point = _gcj02_to_wgs84(GeoPoint(longitude_deg=x, latitude_deg=y))
        return point.longitude_deg, point.latitude_deg
    if source not in ("EPSG:4326", "WGS84", "WGS 84"):
        x, y = _projector(source).transform(x, y)
    if not (-180 <= x <= 180 and -90 <= y <= 90):
        raise ValueError("Invalid longitude/latitude after coordinate conversion.")
    return x, y
