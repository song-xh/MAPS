"""Resolve local order dates from instants, wall clocks and explicitly selected date sources."""

import re
from datetime import UTC, date, datetime, time


def parse_clock(text, zone, pattern="auto"):
    value = text.strip()
    try:
        numeric = value.split(".", 1)[0].lstrip("-")
        if pattern in ("unix_s", "unix_ms") or (
            pattern == "auto" and numeric.isdecimal() and len(numeric) in (9, 10, 13)
        ):
            ms = pattern == "unix_ms" or pattern == "auto" and len(numeric) == 13
            stamp = datetime.fromtimestamp(float(value) / (1000 if ms else 1), zone)
        elif pattern and pattern != "auto":
            if "%z" in pattern:
                stamp = datetime.strptime(value, pattern).astimezone(zone)
            else:
                stamp = datetime.strptime(value, pattern).replace(tzinfo=zone)
            if not any(field in pattern for field in ("%Y", "%y", "%j", "%d")):
                stamp = stamp.time()
        elif ":" in value and value.split(":", 1)[0].isdigit():
            stamp = time.fromisoformat(value)
        else:
            value = value.replace("/", "-")
            stamp = datetime.fromisoformat(value)
    except (ValueError, OSError, OverflowError) as exc:
        raise ValueError(f"Invalid time {text!r}. Check the time format.") from exc
    day = None
    if isinstance(stamp, datetime):
        if stamp.tzinfo is not None:
            stamp = stamp.astimezone(zone)
        day = stamp.date().isoformat()
    return stamp.hour * 3600 + stamp.minute * 60 + stamp.second, day


def source_day(text, pattern="auto"):
    try:
        if pattern and pattern != "auto":
            return (
                datetime.strptime(text, pattern).replace(tzinfo=UTC).date().isoformat()
            )
        return date.fromisoformat(
            text.strip().split(" ", 1)[0].replace("/", "-")
        ).isoformat()
    except ValueError as exc:
        raise ValueError(f"Invalid date {text!r}. Check the date format.") from exc


def suggested_day(name):
    match = re.search(r"(?<!\d)((?:19|20)\d{2})[-_.]?(\d\d)[-_.]?(\d\d)(?!\d)", name)
    if match:
        try:
            return date.fromisoformat("-".join(match.groups())).isoformat()
        except ValueError:
            pass
    return None
