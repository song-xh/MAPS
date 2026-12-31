"""Reusable field mappings and generation rules, scoped to the current workspace."""

import json
from uuid import uuid4

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from .storage import database, home

router = APIRouter(prefix="/api/mapping-templates")


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    columns: list[str] = Field(min_length=1)
    header: bool
    mapping: dict[str, str]
    encoding: str | None = None
    delimiter: str | None = None
    header_row: int | None = None
    timezone: str | None = None
    time_format: str | None = None
    date_format: str | None = None
    date_source: str | None = None
    deduplication: str | None = None
    dedup_fields: list[str] | None = None
    crs: str | None = None
    adaptation: dict[str, str] | None = None
    pickup_probability: float | None = None
    pickup_fare: list[float] | None = None
    dropoff_fare: float | None = None
    capacity_units: list[int] | None = None
    pickup_value: str | None = None
    dropoff_value: str | None = None
    seed: int | None = None


class Template(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)
    name: str = Field(min_length=1)
    settings: Settings


def initialize(root):
    with database(root) as db:
        db.execute(
            "CREATE TABLE IF NOT EXISTS mapping_templates (id TEXT PRIMARY KEY, name TEXT, settings TEXT)"
        )


@router.get("")
def templates() -> list[dict]:
    with database(home()) as db:
        records = db.execute("SELECT * FROM mapping_templates ORDER BY name, id")
        return [{**row, "settings": json.loads(row["settings"])} for row in records]


@router.post("")
def create(template: Template) -> dict:
    key = uuid4().hex
    with database(home()) as db:
        db.execute(
            "INSERT INTO mapping_templates VALUES (?, ?, ?)",
            (key, template.name, template.settings.model_dump_json(exclude_none=True)),
        )
    return {"id": key, **template.model_dump(exclude_none=True)}


@router.put("/{key}")
def update(key: str, template: Template) -> dict:
    with database(home()) as db:
        result = db.execute(
            "UPDATE mapping_templates SET name=?,settings=? WHERE id=?",
            (template.name, template.settings.model_dump_json(exclude_none=True), key),
        )
        if not result.rowcount:
            raise FileNotFoundError("Mapping template not found.")
    return {"id": key, **template.model_dump(exclude_none=True)}


@router.delete("/{key}")
def delete(key: str) -> dict:
    with database(home()) as db:
        if not db.execute("DELETE FROM mapping_templates WHERE id=?", (key,)).rowcount:
            raise FileNotFoundError("Mapping template not found.")
    return {"id": key}
