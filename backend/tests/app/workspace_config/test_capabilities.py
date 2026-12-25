# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     http://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.
# ========= Copyright 2025-2026 @ Eigent.ai All Rights Reserved. =========

import json
import traceback
from copy import deepcopy

import pytest

from app.workspace_config.capabilities import ModelCapabilityRegistry
from app.workspace_config.models import (
    ThinkingEffort,
    UnsupportedThinkingEffortError,
    WorkspaceConfigError,
)


@pytest.mark.parametrize("effort", tuple(ThinkingEffort))
def test_astra_preserves_all_efforts(effort):
    capability = ModelCapabilityRegistry().resolve(
        model_platform="azure", model_type="gpt-6-astra"
    )
    resolution = capability.resolve(effort, allow_dynamic_remap=True)
    assert resolution.requested is effort
    assert resolution.effective is effort
    assert resolution.provider_value == effort.value
    assert resolution.provider_parameter_name == "reasoning_effort"
    assert not resolution.remapped


@pytest.mark.parametrize("platform", ["openai", "azure"])
@pytest.mark.parametrize("is_cloud", [False, True])
@pytest.mark.parametrize("effort", tuple(ThinkingEffort))
def test_luna_tools_preserve_effort_and_require_responses(
    platform, is_cloud, effort
):
    capability = ModelCapabilityRegistry().resolve(
        model_platform=platform,
        model_type="gpt-6-luna",
        api_mode="chat_completions",
        has_function_tools=True,
        is_cloud=is_cloud,
    )
    resolution = capability.resolve(effort)
    assert capability.source == "catalog"
    assert capability.transport == "responses"
    assert resolution.provider_parameter_name == "reasoning.effort"
    assert resolution.provider_value == effort.value
    assert not resolution.remapped


@pytest.mark.parametrize("platform", ["openai", "azure"])
def test_sol_accepts_low_medium_and_high_only(platform):
    capability = ModelCapabilityRegistry().resolve(
        model_platform=platform, model_type="gpt-6-sol"
    )
    assert capability.source == "catalog"
    assert capability.supported_efforts == (
        ThinkingEffort.LOW,
        ThinkingEffort.MEDIUM,
        ThinkingEffort.HIGH,
    )
    assert capability.resolve(None).provider_value == "medium"
    for effort in (ThinkingEffort.XHIGH, ThinkingEffort.MAX):
        with pytest.raises(
            UnsupportedThinkingEffortError, match="low, medium, high"
        ):
            capability.resolve(effort, allow_dynamic_remap=True)


@pytest.mark.parametrize(
    "platform,model,revision",
    [
        (
            "openai",
            "gpt-6-astra",
            "modelcap_771b7c57cf6ad8af6b71de109c8d64846869f2d749366713dcf1effa8427e0c2",
        ),
        (
            "azure",
            "gpt-6-astra",
            "modelcap_7b279ce664615947033118b66c4787dbc40a961ae5713f63489cd643dd691d8e",
        ),
        (
            "openai",
            "gpt-6-luna",
            "modelcap_d5d22d79638549ce3b8ad67c63bd1d6eb784b1d9e1d6eec1c98fa373c84afc86",
        ),
        (
            "azure",
            "gpt-6-luna",
            "modelcap_e417cbf8c459285e7200b85416d634e87c8ce0ca2aeae92fe542df6216a9f29c",
        ),
    ],
)
def test_registering_a_model_keeps_other_capability_revisions(
    platform, model, revision
):
    # Attempts pin these revisions, and Resume refuses a changed one.
    capability = ModelCapabilityRegistry().resolve(
        model_platform=platform, model_type=model
    )
    assert capability.capability_revision == revision


@pytest.mark.parametrize("remap", [False, True])
@pytest.mark.parametrize("effort", tuple(ThinkingEffort))
def test_unknown_records_requested_effort_but_sends_provider_default(
    effort, remap
):
    capability = ModelCapabilityRegistry().resolve(
        model_platform="azure", model_type="unregistered-deployment"
    )
    resolved = capability.resolve(effort, allow_dynamic_remap=remap)
    assert resolved.requested is effort
    # MEDIUM is the legacy persisted sentinel, not a value that is sent.
    assert resolved.effective is ThinkingEffort.MEDIUM
    assert resolved.provider_parameter_name is None
    assert resolved.provider_value == "provider_default"
    assert resolved.capability_revision == capability.capability_revision
    assert resolved.remapped is False
    assert capability.snapshot()["status"] == "unknown_model"
    assert capability.snapshot()["supported_efforts"] == []


def _metadata(model_type="nebula-2027", platform="azure"):
    return {
        "schema_version": 1,
        "revision": "fixture-v1",
        "model_platform": platform,
        "model_type": model_type,
        "supported_efforts": ["low", "medium", "high", "xhigh", "max"],
        "default_effort": "medium",
        "provider_mapping": {
            effort.value: effort.value for effort in ThinkingEffort
        },
        "transport_parameters": {
            "chat_completions": "reasoning_effort",
            "responses": "reasoning.effort",
        },
        "default_transport": "chat_completions",
        "tools_transport": "responses",
    }


@pytest.mark.parametrize("platform", ["openai", "azure"])
@pytest.mark.parametrize("transport", ["responses", "chat_completions"])
def test_catalog_future_model_without_known_prefix(
    tmp_path, monkeypatch, platform, transport
):
    catalog = {
        "schema_version": 1,
        "revision": "fixture-v1",
        "models": [_metadata(platform=platform)],
    }
    catalog_path = tmp_path / "catalog.json"
    catalog_path.write_text(json.dumps(catalog))
    monkeypatch.setenv("EIGENT_MODEL_CAPABILITY_CATALOG", str(catalog_path))
    capability = ModelCapabilityRegistry().resolve(
        model_platform=platform, model_type="nebula-2027", api_mode=transport
    )
    resolution = capability.resolve("max")
    assert resolution.provider_value == "max"
    assert capability.source == "catalog"
    assert capability.transport == transport
    assert resolution.provider_parameter_name == (
        "reasoning.effort" if transport == "responses" else "reasoning_effort"
    )


def test_provider_override_precedes_catalog_and_is_scoped():
    metadata = _metadata("gpt-6-astra")
    metadata["provider_mapping"]["max"] = "xhigh"
    capability = ModelCapabilityRegistry().resolve(
        model_platform="azure",
        model_type="gpt-6-astra",
        provider_override=metadata,
    )
    assert capability.resolve("max").provider_value == "xhigh"
    assert capability.source == "provider_override"
    with pytest.raises(WorkspaceConfigError, match="scope_mismatch"):
        ModelCapabilityRegistry().resolve(
            model_platform="azure",
            model_type="other-deployment",
            provider_override=metadata,
        )


@pytest.mark.parametrize(
    "mutation",
    [
        {"schema_version": 2},
        {"revision": ""},
        {"supported_efforts": ["low"]},
        {"provider_mapping": {"max": "ultra"}},
        {"transport_parameters": {"responses": "reasoning_effort"}},
        {"transport_parameters": {"chat_completions": "reasoning.effort"}},
        {"api_key": "must-never-appear-in-error"},
    ],
)
def test_invalid_override_fails_closed_without_echoing_config(mutation):
    with pytest.raises(
        WorkspaceConfigError, match="invalid_model_capability_override"
    ) as error:
        ModelCapabilityRegistry().resolve(
            model_platform="azure",
            model_type="nebula-2027",
            provider_override={**_metadata(), **mutation},
        )
    assert "must-never-appear" not in str(error.value)
    assert "must-never-appear" not in "".join(
        traceback.format_exception(error.value)
    )


@pytest.mark.parametrize("api_mode", [[], {}, 1, "invalid"])
def test_invalid_transport_is_a_capability_error(api_mode):
    with pytest.raises(
        WorkspaceConfigError, match="unsupported_model_transport"
    ):
        ModelCapabilityRegistry().resolve(
            model_platform="azure", model_type="gpt-6-astra", api_mode=api_mode
        )


def test_revision_pins_mapping_transport_and_metadata():
    metadata = _metadata()

    def resolve(value, mode="responses"):
        return (
            ModelCapabilityRegistry()
            .resolve(
                model_platform="azure",
                model_type="nebula-2027",
                provider_override=value,
                api_mode=mode,
            )
            .capability_revision
        )

    initial = resolve(metadata)
    assert initial == resolve(deepcopy(metadata))
    assert initial != resolve(metadata, "chat_completions")
    assert initial != resolve({**metadata, "revision": "fixture-v2"})
    changed = deepcopy(metadata)
    changed["provider_mapping"]["max"] = "xhigh"
    assert initial != resolve(changed)


@pytest.mark.parametrize(
    "model",
    ["gpt-6-astra-future", "gpt-6-astra-alias", "gpt-6-luna-alias", "gpt-7"],
)
def test_unregistered_astra_like_aliases_are_unknown(model):
    capability = ModelCapabilityRegistry().resolve(
        model_platform="azure", model_type=model
    )
    assert capability.supported_efforts == ()
    # Not inferred from the alias: max is recorded but never sent.
    resolved = capability.resolve("max")
    assert resolved.requested is ThinkingEffort.MAX
    assert resolved.provider_parameter_name is None
    assert resolved.provider_value == "provider_default"


def test_invalid_catalog_does_not_fall_back_to_prefixes():
    with pytest.raises(
        WorkspaceConfigError, match="invalid_model_capability_catalog"
    ):
        ModelCapabilityRegistry(
            {"schema_version": 2, "revision": "v2", "models": []}
        )
    with pytest.raises(
        WorkspaceConfigError, match="invalid_model_capability_catalog"
    ):
        ModelCapabilityRegistry(
            {
                "schema_version": 1,
                "revision": "v1",
                "models": [_metadata(), _metadata()],
            }
        )


@pytest.mark.parametrize(
    "model",
    [
        "gemini-2.5-pro",
        "gemini-2.5-flash",
        "gemini-3-flash",
        "Gemini-3.1-Pro ",
        "models/gemini-2.5-flash",
    ],
)
def test_gemini_thinking_models_are_recognised_by_name(model):
    capability = ModelCapabilityRegistry().resolve(
        model_platform="gemini", model_type=model
    )
    assert capability.source == "legacy_adapter"
    assert capability.transport == "chat_completions"
    assert capability.provider_parameter_name == "reasoning_effort"
    assert capability.supported_efforts == (
        ThinkingEffort.LOW,
        ThinkingEffort.MEDIUM,
        ThinkingEffort.HIGH,
    )
    assert capability.default_effort is ThinkingEffort.HIGH
    for effort in (ThinkingEffort.LOW, ThinkingEffort.MEDIUM):
        resolved = capability.resolve(effort, allow_dynamic_remap=False)
        assert resolved.provider_value == effort.value
        assert not resolved.remapped


@pytest.mark.parametrize("effort", [ThinkingEffort.XHIGH, ThinkingEffort.MAX])
def test_gemini_runs_a_higher_effort_at_high(effort):
    capability = ModelCapabilityRegistry().resolve(
        model_platform="gemini", model_type="gemini-2.5-pro"
    )
    resolved = capability.resolve(effort, allow_dynamic_remap=True)
    assert resolved.requested is effort
    assert resolved.effective is ThinkingEffort.HIGH
    assert resolved.provider_value == "high"
    assert resolved.remapped


@pytest.mark.parametrize(
    "platform,model,kwargs",
    [
        ("gemini", "gemini-2.0-flash", {}),
        ("gemini", "gemini-1.5-pro", {}),
        ("gemini", "gemma-3-27b-it", {}),
        # Gemini has no Responses endpoint for the effort to ride on.
        ("gemini", "gemini-2.5-pro", {"api_mode": "responses"}),
        # Eigent Cloud keeps its own checks.
        ("gemini", "gemini-2.5-pro", {"is_cloud": True}),
        # Only the Gemini provider is matched by name.
        ("openai-compatible-model", "gemini-2.5-pro", {}),
    ],
)
def test_other_gemini_routes_stay_at_provider_default(platform, model, kwargs):
    capability = ModelCapabilityRegistry().resolve(
        model_platform=platform, model_type=model, **kwargs
    )
    assert capability.supported_efforts == ()
    assert capability.snapshot()["status"] == "unknown_model"
