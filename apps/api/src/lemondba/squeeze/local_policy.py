"""Strict local model policy.

Lemonade can route requests to remote cloud providers alongside local models, so a
localhost API address does not prove that inference is local. In strict local mode
LemonDBA uses a model only when the server's own metadata positively identifies it as a
locally executed, downloaded model. Anything it cannot verify is refused with a reason.
"""

from __future__ import annotations

import ipaddress
from dataclasses import dataclass, field
from urllib.parse import urlparse

from lemondba.squeeze.provider import ModelInfo

# Recipes that execute on this machine, per the Lemonade documentation.
LOCAL_RECIPES = frozenset(
    {
        "llamacpp",
        "flm",
        "ryzenai-llm",
        "oga-cpu",
        "oga-hybrid",
        "oga-npu",
        "oga-igpu",
        "vllm",
    }
)
# Fields Lemonade sets only on cloud-routed models.
_CLOUD_FIELDS = (
    "cloud_provider",
    "cost_tier",
    "cost_input_per_million",
    "cost_output_per_million",
)
# Fields that mark a model as a router or collection that may dispatch elsewhere.
_ROUTING_FIELDS = ("routing", "models")


@dataclass
class LocalVerdict:
    verified_local: bool
    reasons: list[str] = field(default_factory=list)

    @property
    def summary(self) -> str:
        return "; ".join(self.reasons)


def assess_endpoint(base_url: str, allowed_hosts: list[str]) -> LocalVerdict:
    """The endpoint must be on this machine (loopback) or an explicitly allowed host alias."""
    host = (urlparse(base_url).hostname or "").lower()
    if not host:
        return LocalVerdict(False, [f"endpoint '{base_url}' has no host"])
    if host == "localhost" or host in {h.lower() for h in allowed_hosts}:
        return LocalVerdict(True, [f"endpoint host '{host}' is this machine"])
    try:
        if ipaddress.ip_address(host).is_loopback:
            return LocalVerdict(True, [f"endpoint host '{host}' is a loopback address"])
    except ValueError:
        pass
    return LocalVerdict(
        False,
        [
            f"endpoint host '{host}' is not loopback and is not listed in "
            "LEMONDBA_LEMONADE_ALLOWED_HOSTS"
        ],
    )


def assess_model(model: ModelInfo, cloud_providers: list[str] | None = None) -> LocalVerdict:
    """Decide whether the server's metadata proves this model runs locally."""
    raw = model.raw
    problems: list[str] = []

    recipe = (model.recipe or "").lower()
    if recipe == "cloud":
        problems.append("recipe is 'cloud' (requests are sent to a remote provider)")
    for name in _CLOUD_FIELDS:
        # "free" / zero cost is how a server may describe a local model; anything else
        # means requests are billed by a remote provider.
        if raw.get(name) not in (None, "", [], {}, "free", 0, 0.0):
            problems.append(f"model metadata has cloud field '{name}'")
    for name in _ROUTING_FIELDS:
        if raw.get(name) not in (None, "", [], {}):
            problems.append(
                f"model metadata has '{name}': it is a router or collection whose target "
                "cannot be verified"
            )
    prefix = model.id.split(".", 1)[0].lower() if "." in model.id else None
    if prefix and prefix in {p.lower() for p in (cloud_providers or [])}:
        problems.append(f"model id is prefixed with configured cloud provider '{prefix}'")
    if problems:
        return LocalVerdict(False, problems)

    if not recipe:
        return LocalVerdict(False, ["server reported no recipe; local execution is unverified"])
    if recipe not in LOCAL_RECIPES:
        return LocalVerdict(
            False, [f"recipe '{recipe}' is not a known local execution backend; unverified"]
        )
    if model.downloaded is not True:
        return LocalVerdict(
            False, ["server does not report the model weights as downloaded to this machine"]
        )
    return LocalVerdict(
        True, [f"recipe '{recipe}' executes locally and weights are downloaded on this machine"]
    )
