"""The city selector can open a complete archive or start an editable target comparison."""

from fastapi.testclient import TestClient

from maps_demo.presets import _write_gzip, preset_settings
from maps_workbench import replay
from maps_workbench.api import app
from maps_workbench.spec import TARGET, ExperimentSpec


def test_city_designs_without_saved_frames(tmp_path, monkeypatch):
    monkeypatch.setattr(replay, "PRESET_ROOT", tmp_path)
    choices = TestClient(app).get("/api/scenario-presets").raise_for_status().json()
    assert [item["spec"]["scenario"]["dataset"] for item in choices] == ["chengdu", "shanghai"]
    for choice in choices:
        assert choice["replay_id"] is None and choice["counts"] is None
        spec = ExperimentSpec.model_validate(choice["spec"])
        scenario = spec.scenario
        original = preset_settings(scenario.dataset)
        assert scenario.network == scenario.dataset
        for key, value in scenario.model_dump().items():
            if key in original:
                assert value == original[key]
        assert spec.profile.mode == TARGET and spec.profile.primary_platform == "P1"
        assert spec.algorithms == original["algorithms"] and spec.seeds == [11]


def test_city_design_uses_recorded_inputs_and_requires_all_chunks(tmp_path, monkeypatch):
    monkeypatch.setattr(replay, "PRESET_ROOT", tmp_path)
    folder = tmp_path / "shanghai"
    settings = {**preset_settings("shanghai"), "seed": 37}
    settings["sources"]["P1"], settings["sources"]["P2"] = settings["sources"]["P2"], settings["sources"]["P1"]
    counts = {p: {"pickup": i + 1, "dropoff": 1} for i, p in enumerate(settings["sources"])}
    runs = {key: {"files": [key + "/frames-0000.json.gz"]} for key in settings["algorithms"]}
    _write_gzip(folder / "manifest.json.gz", {"settings": settings, "counts": counts, "runs": runs})
    _write_gzip(folder / "shared.json.gz", {})
    assert replay.scenario_presets()[1]["replay_id"] is None
    for run in runs.values():
        _write_gzip(folder / run["files"][0], [])
    choice = replay.scenario_presets()[1]
    assert choice["replay_id"] == "preset:shanghai:rl-capa"
    assert choice["counts"] == counts
    assert choice["spec"]["scenario"]["sources"] == settings["sources"]
    assert choice["spec"]["seeds"] == [37]
