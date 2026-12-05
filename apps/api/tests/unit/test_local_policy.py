from __future__ import annotations

from typing import Any

import pytest

from lemondba.squeeze.local_policy import assess_endpoint, assess_model
from lemondba.squeeze.provider import ModelInfo


def model(**raw: Any) -> ModelInfo:
    raw.setdefault("id", "Qwen3-4B-GGUF")
    raw.setdefault("recipe", "llamacpp")
    raw.setdefault("downloaded", True)
    return ModelInfo(
        id=raw["id"],
        recipe=raw.get("recipe"),
        downloaded=raw.get("downloaded"),
        cloud_provider=raw.get("cloud_provider"),
        raw=raw,
    )


def test_downloaded_local_recipe_is_verified() -> None:
    verdict = assess_model(model())
    assert verdict.verified_local
    assert "llamacpp" in verdict.summary


@pytest.mark.parametrize(
    "raw,expected",
    [
        ({"recipe": "cloud"}, "recipe is 'cloud'"),
        ({"cloud_provider": "fireworks"}, "cloud field 'cloud_provider'"),
        ({"cost_input_per_million": 0.2}, "cloud field 'cost_input_per_million'"),
        ({"cost_tier": "medium"}, "cloud field 'cost_tier'"),
        ({"routing": {"strategy": "cost"}}, "router or collection"),
        ({"models": ["a", "b"]}, "router or collection"),
        ({"recipe": None}, "no recipe"),
        ({"recipe": "some-new-backend"}, "not a known local execution backend"),
        ({"downloaded": False}, "weights as downloaded"),
        ({"downloaded": None}, "weights as downloaded"),
    ],
)
def test_anything_unverifiable_is_refused_with_a_reason(raw: dict[str, Any], expected: str) -> None:
    verdict = assess_model(model(**raw))
    assert not verdict.verified_local
    assert expected in verdict.summary


def test_free_cost_tier_does_not_disqualify_a_local_model() -> None:
    assert assess_model(model(cost_tier="free", cost_input_per_million=0)).verified_local


def test_configured_cloud_provider_prefix_is_refused() -> None:
    verdict = assess_model(
        model(id="fireworks.qwen3-235b", recipe="llamacpp"), cloud_providers=["fireworks"]
    )
    assert not verdict.verified_local
    assert "cloud provider 'fireworks'" in verdict.summary


@pytest.mark.parametrize(
    "url,allowed,ok",
    [
        ("http://localhost:13305/v1", [], True),
        ("http://127.0.0.1:13305/api/v1", [], True),
        ("http://[::1]:13305/v1", [], True),
        ("http://host.docker.internal:13305/v1", ["host.docker.internal"], True),
        ("http://host.docker.internal:13305/v1", [], False),
        ("https://api.example.com/v1", [], False),
        ("http://10.0.0.8:13305/v1", [], False),
    ],
)
def test_endpoint_must_be_this_machine(url: str, allowed: list[str], ok: bool) -> None:
    assert assess_endpoint(url, allowed).verified_local is ok
