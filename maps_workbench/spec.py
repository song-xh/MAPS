"""Public JSON protocol used by both experiment entry points."""

from pathlib import Path
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from mpcs import arguments

from . import assets

ALL = "all_platform_evaluation"
TARGET = "target_platform_demo"
MIXED = "custom_mixed_policy"
Clock = Annotated[str, Field(pattern=r"^(?:[01]\d|2[0-3]):[0-5]\d$")]
Quota = Annotated[int, Field(ge=0)] | Literal["all"]


class ScenarioConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dataset: str = "synthetic"
    network: str = "synthetic"
    split: Literal["train", "validation", "test"] = "test"
    platforms: int = Field(default=4, ge=2, le=16)
    sources: dict[str, str] = {}
    allocation: Literal["original", "weighted"] | None = None
    partition_seed: int = Field(default=42, ge=0)
    weights: dict[str, Annotated[float, Field(gt=0, le=100)]] = {}
    pickups_per_platform: Quota = 10
    dropoffs_per_platform: Quota = 0
    vehicles_per_platform: int = Field(default=2, gt=0)
    vehicle_capacity: int | None = Field(default=None, gt=0)
    speed_kmh: float = Field(default=arguments.EV_SPEED_KM_PER_S * 3600, gt=0)
    window_start: Clock = "00:00"
    window_end: Clock | Literal["24:00"] = "00:01"
    step_size_s: Literal[10, 15, 20, 30, 60] = 30
    deadline_s: int = Field(default=60, gt=0)
    service_radius_km: float = Field(default=10, gt=0)
    sharing_rate: float = Field(default=0.3, ge=0, le=1)

    @model_validator(mode="after")
    def check_window(self):
        if self.vehicle_capacity is None:
            self.vehicle_capacity = 3 if self.dataset == "synthetic" else arguments.VEHICLE_CAPACITY
        if self.window_start >= self.window_end:
            raise ValueError("Arrival window end must follow its start")
        if self.window_end == "24:00" and self.dataset == "synthetic":
            raise ValueError("Synthetic scenarios must finish by 23:59")
        if self.dataset == "synthetic" and "all" in (self.pickups_per_platform, self.dropoffs_per_platform):
            raise ValueError("Choose numeric sample sizes for Synthetic")
        if self.pickups_per_platform == self.dropoffs_per_platform == 0:
            raise ValueError("Choose at least one pickup or dropoff")
        return self


class EvaluationProfile(BaseModel):
    model_config = ConfigDict(extra="forbid")
    mode: Literal["all_platform_evaluation", "target_platform_demo", "custom_mixed_policy"] = ALL
    primary_platform: str = "P1"
    local_matcher: str = "greedy"
    cross_mechanism: str = "paper"
    platform_policies: dict[str, str] = {}
    learner_platform: str = "P1"


class RunConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")
    algorithm: str
    seed: int = Field(ge=0)
    params: dict = {}
    model: str | None = None


class ResearchQuestion(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    text: str = Field(min_length=1)
    factor: str = "Dispatch method"
    scope: str = "All sampled pickups"
    metric: str = "Operating profit"
    controls: str = "Same orders, initial fleet and seed"


class Variant(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True, allow_inf_nan=False)
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    name: str = Field(min_length=1)
    factor: str
    value: bool | int | float | str


class ExperimentSpec(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: str = Field(default="Platform evaluation", min_length=1)
    question: ResearchQuestion | None = None
    scenario: ScenarioConfig = ScenarioConfig()
    profile: EvaluationProfile = EvaluationProfile()
    algorithms: list[str] = Field(default=["greedy"], min_length=1)
    seeds: list[Annotated[int, Field(ge=0)]] = Field(default=[11], min_length=1)
    parameters: dict[str, dict] = {}
    models: dict[str, str] = {}
    variants: list[Variant] = []

    @model_validator(mode="after")
    def check_design(self):
        p = self.profile
        ids = {f"P{i+1}" for i in range(self.scenario.platforms)}
        if len(set(self.algorithms)) != len(self.algorithms) or len(set(self.seeds)) != len(self.seeds):
            raise ValueError("Select distinct methods and seeds")
        if self.variants:
            if len(self.algorithms) != 1:
                raise ValueError("Controlled variants require exactly one baseline method or lineup.")
            ids_used, names = {"baseline"}, {"baseline"}
            for variant in self.variants:
                if variant.id in ids_used or variant.name.casefold() in names:
                    raise ValueError("Give each variant a distinct ID and name. Baseline is reserved.")
                ids_used.add(variant.id)
                names.add(variant.name.casefold())
        if p.mode == TARGET and p.primary_platform not in ids:
            raise ValueError("Target platform is outside the scenario")
        if p.mode == MIXED:
            if self.algorithms != ["mixed"] or set(p.platform_policies) != ids:
                raise ValueError("Select a mixed lineup with one policy per platform")
        elif "mixed" in self.algorithms:
            raise ValueError("Mixed lineups require the mixed evaluation profile")
        return self


def resolve_scenario(root: Path, scenario: ScenarioConfig, *, training=False) -> dict:
    """Freeze source selection, ownership and sampling for training or evaluation."""
    from .allocation import counts, plan

    dataset = assets.get_asset(root, "datasets", scenario.dataset)
    allocation = plan(dataset, scenario, training=training)
    network = assets.get_asset(root, "networks", scenario.network)
    if not network["available"]:
        raise ValueError("Dataset or network is unavailable. Check local files.")
    settings = {**allocation,
                "dataset_name": dataset["name"], "network_name": network["name"],
                "speed_km_per_s": scenario.speed_kmh / 3600,
                "dataset_version": dataset["version"], "network_version": network["version"]}
    if scenario.dataset != "synthetic":
        preview = counts(settings)
        if preview["errors"]:
            raise ValueError(" ".join(preview["errors"]))
        settings.update(sample_counts=preview["sampled"])
    if settings.get("dataset_path"):
        settings.update(order_crs=dataset["crs"],
                        network_path=assets.network_detail(root, scenario.network)["path"],
                        timezone=dataset.get("timezone", "Asia/Shanghai"))
        if dataset.get("derivation"):
            settings.update(import_seed=dataset["seed"], derivation=dataset["derivation"])
        for key in ("source_timezones", "deduplication", "generated", "max_distance_m"):
            if key in dataset:
                settings[key] = dataset[key]
    return settings


def resolve(root: Path, spec: ExperimentSpec) -> list[dict]:
    from .algorithms import resolve_algorithm

    scenario = spec.scenario
    settings = {**resolve_scenario(root, scenario), **spec.profile.model_dump()}
    if spec.profile.mode == TARGET and "rl-capa" in spec.algorithms and scenario.sharing_rate > 0.7:
        raise ValueError("DAPA requires sharing rate ≤ 0.7")
    resolved = []
    for method in spec.algorithms:
        run = RunConfig(algorithm=method, seed=spec.seeds[0], params=spec.parameters.get(method, {}),
                        model=spec.models.get(method))
        inputs = {**settings, **run.model_dump()}
        configured = resolve_algorithm(root, inputs)
        if spec.variants:
            from .variants import conditions

            designs = conditions(root, spec, inputs, configured)
        else:
            designs = [configured]
        resolved.extend({**design, "seed": seed} for design in designs for seed in spec.seeds)
    return resolved
