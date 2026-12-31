"""Train a shared LOCAL/RELEASE policy on simulated operating profit."""

import torch
from torch import nn

from mpcs.core.Domain import ParcelAction

NAME = "tiny-pool"
ALGORITHMS = {
    NAME: {
        "name": "Tiny Pool",
        "description": "A shared two-action policy trained with episodic policy gradients.",
        "family": "deep_learning",
        "framework": "PyTorch",
        "training_schema": {"properties": {
            "learning_rate": {"type": "number", "title": "Learning rate", "exclusiveMinimum": 0, "default": 0.01},
        }},
        "schema": {"properties": {
            "local_threshold": {"type": "number", "title": "Local probability threshold",
                                "minimum": 0, "maximum": 1, "default": 0.5},
        }},
    },
}


def _network():
    return nn.Sequential(nn.Linear(3, 8), nn.Tanh(), nn.Linear(8, 1))


def _logits(model, config, observation):
    pickups = observation.waiting_pickups
    now = observation.frame.current_time_s
    load = len(pickups) / max(1, len(observation.vehicles))
    features = [[p.fare_amount / config.parcel.fare_normalization_scale,
                 (now - p.arrival_time_s) / max(1, p.deadline_s - p.arrival_time_s), load] for p in pickups]
    return model(model[0].weight.new_tensor(features)).squeeze(-1)


def _actions(observation, local):
    return {p.parcel_id: ParcelAction.LOCAL if keep else ParcelAction.RELEASE
            for p, keep in zip(observation.waiting_pickups, local.tolist())}


def train(*, config, settings, prepared, play_episode, output_dir, seed, episodes,
          device, parameters, on_episode, check_cancelled):
    torch.manual_seed(seed)
    model = _network().to(device)
    optimizer = torch.optim.Adam(model.parameters(), lr=parameters["learning_rate"])
    mixed = settings["algorithm"] == "mixed"
    platforms = [settings["learner_platform"]] if mixed else list(config.platform_ids)

    def sample(config, platform, observation):
        if not observation.waiting_pickups:
            return {}
        dist = torch.distributions.Bernoulli(logits=_logits(model, config, observation))
        local = dist.sample()
        log_probs.append(dist.log_prob(local))
        return _actions(observation, local)

    for episode in range(1, episodes + 1):
        check_cancelled()
        log_probs = []
        summary = play_episode(sample, seed + episode - 1)
        profit = sum(summary["profit_by_platform"][p] for p in platforms)
        reward = profit / config.reward.normalization_scale
        loss = -reward * torch.cat(log_probs).mean()
        optimizer.zero_grad()
        loss.backward()
        optimizer.step()
        on_episode({"episode": episode, "learner": platforms[0] if mixed else "joint",
                    "reward": reward, "actor_loss": loss.item(), "operating_profit": summary["operating_profit"],
                    "assignment_rate": summary["assignment_rate"]})

    path = output_dir / "tiny-pool.pt"
    torch.save({"algorithm": NAME, "schema_version": 1, "platform_ids": platforms,
                "parameters": parameters, "weights": model.cpu().state_dict()}, path)
    return path


def _read(path):
    state = torch.load(path, map_location="cpu", weights_only=True)
    if state.get("algorithm") != NAME or state.get("schema_version") != 1:
        raise ValueError("Expected Tiny Pool checkpoint version 1")
    model = _network()
    model.load_state_dict(state["weights"])
    return state, model.eval()


def inspect_checkpoint(path):
    state, _ = _read(path)
    return {key: state[key] for key in ("platform_ids", "schema_version", "parameters")}


def load_policy(path, parameters):
    _, model = _read(path)

    @torch.inference_mode()
    def decide(config, platform, observation):
        if not observation.waiting_pickups:
            return {}
        probabilities = _logits(model, config, observation).sigmoid()
        return _actions(observation, probabilities >= parameters["local_threshold"])

    return decide


def register(runner):
    runner.register_learner(NAME, inspect_checkpoint=inspect_checkpoint, load_policy=load_policy, train=train)
