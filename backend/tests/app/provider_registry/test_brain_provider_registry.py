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

import sys
import textwrap

import pytest

from app.hands.local_sandbox import LocalSandboxProvider
from app.provider_registry import (
    CHANNEL_ADAPTER,
    PROVIDER_MODULES_SETTING,
    RUN_RECORD_BACKUP,
    SANDBOX,
    ProviderConfigError,
    ProviderRegistry,
    load_providers,
    registry as registry_module,
)

SANDBOX_MODULE = """
    from app.hands.local_sandbox import LocalSandboxProvider


    class NewFileSandbox(LocalSandboxProvider):
        name = "from-new-file"


    def register_providers(registry):
        registry.register("sandbox", "from-new-file", NewFileSandbox)
"""

CHANNEL_MODULE = """
    from app.channels.interface import IChannelAdapter


    class _Adapter(IChannelAdapter):
        channel_type = ""

        async def start(self):
            return None

        async def stop(self):
            return None

        async def send_message(self, session_id, content):
            return None

        def get_channel_type(self):
            return self.channel_type


    class FirstAdapter(_Adapter):
        channel_type = "first"


    class SecondAdapter(_Adapter):
        channel_type = "second"


    def register_providers(registry):
        registry.register("channel_adapter", "first", FirstAdapter)
        registry.register("channel_adapter", "second", SecondAdapter)
"""


@pytest.fixture
def new_module(tmp_path, monkeypatch):
    """Write a provider module to a new file that Python can import."""

    monkeypatch.syspath_prepend(str(tmp_path))
    created: list[str] = []

    def write(name: str, source: str) -> str:
        (tmp_path / f"{name}.py").write_text(
            textwrap.dedent(source), encoding="utf-8"
        )
        created.append(name)
        return name

    yield write
    for name in created:
        sys.modules.pop(name, None)


def _registry(**environment: str) -> ProviderRegistry:
    return ProviderRegistry(environment=lambda: environment)


def test_defaults_keep_the_built_in_providers():
    registry = _registry()

    assert registry.check() == {
        "sandbox": ("local",),
        "channel_adapter": (),
        "run_record_backup": ("none",),
    }
    assert not registry.is_configured(SANDBOX)
    assert registry.names(SANDBOX) == ("container", "local")
    assert registry.get_all(CHANNEL_ADAPTER) == ()


def test_the_default_provider_is_built_once_and_shared():
    registry = _registry()

    provider = registry.get(SANDBOX)

    assert isinstance(provider, LocalSandboxProvider)
    assert registry.get(SANDBOX) is provider


def test_a_setting_selects_a_built_in_provider():
    registry = _registry(EIGENT_SANDBOX_PROVIDER=" Container ")

    assert registry.is_configured(SANDBOX)
    assert registry.selected(SANDBOX) == ("container",)


def test_a_provider_in_a_new_file_is_used_without_editing_an_existing_one(
    new_module,
):
    module = new_module("eigent_test_new_file_sandbox", SANDBOX_MODULE)
    registry = _registry(
        EIGENT_PROVIDER_MODULES=module,
        EIGENT_SANDBOX_PROVIDER="from-new-file",
    )

    provider = registry.get(SANDBOX)

    assert type(provider).__name__ == "NewFileSandbox"
    assert registry.get(SANDBOX) is provider
    assert registry.modules()[-1] == module
    # The built-in providers are still there beside it.
    assert registry.names(SANDBOX) == ("container", "from-new-file", "local")


def test_several_channel_adapters_are_selected_in_order(new_module):
    module = new_module("eigent_test_new_file_channels", CHANNEL_MODULE)
    registry = _registry(
        EIGENT_PROVIDER_MODULES=module,
        EIGENT_CHANNEL_ADAPTERS="second, first, second",
    )

    adapters = registry.get_all(CHANNEL_ADAPTER)

    assert [adapter.get_channel_type() for adapter in adapters] == [
        "second",
        "first",
    ]
    with pytest.raises(ProviderConfigError, match="get_all"):
        registry.get(CHANNEL_ADAPTER)


def test_an_unknown_provider_name_is_refused_instead_of_defaulted():
    registry = _registry(EIGENT_SANDBOX_PROVIDER="objects")

    with pytest.raises(ProviderConfigError) as error:
        registry.get(SANDBOX)

    message = str(error.value)
    assert "EIGENT_SANDBOX_PROVIDER" in message
    assert "container, local" in message
    assert PROVIDER_MODULES_SETTING in message
    with pytest.raises(ProviderConfigError):
        registry.check()


def test_one_provider_kinds_refuse_a_list():
    registry = _registry(EIGENT_SANDBOX_PROVIDER="local,container")

    with pytest.raises(ProviderConfigError, match="one provider name"):
        registry.selected(SANDBOX)


def test_a_module_that_cannot_be_imported_stops_every_later_use():
    registry = _registry(
        EIGENT_PROVIDER_MODULES="eigent_test_module_that_does_not_exist"
    )

    with pytest.raises(ProviderConfigError, match="Cannot load"):
        registry.load()
    # The built-in default must not be used once the settings are wrong.
    with pytest.raises(ProviderConfigError, match="Cannot load"):
        registry.get(SANDBOX)


def test_a_module_name_that_is_not_a_module_name_is_refused():
    registry = _registry(EIGENT_PROVIDER_MODULES="../outside.py")

    with pytest.raises(ProviderConfigError, match="not a module name"):
        registry.load()


def test_a_module_without_the_hook_is_refused(new_module):
    module = new_module("eigent_test_new_file_no_hook", "VALUE = 1\n")
    registry = _registry(EIGENT_PROVIDER_MODULES=module)

    with pytest.raises(ProviderConfigError, match="register_providers"):
        registry.load()


def test_a_provider_must_implement_the_interface_of_its_kind():
    registry = _registry(EIGENT_SANDBOX_PROVIDER="wrong")
    registry.register(SANDBOX, "wrong", dict)

    with pytest.raises(ProviderConfigError, match="ISandboxProvider"):
        registry.get(SANDBOX)


def test_registration_refuses_duplicates_and_bad_names():
    registry = _registry()
    registry.load()

    with pytest.raises(ProviderConfigError, match="already registered"):
        registry.register(SANDBOX, "local", LocalSandboxProvider)
    with pytest.raises(ProviderConfigError, match="Invalid"):
        registry.register(SANDBOX, "Not A Name", LocalSandboxProvider)
    with pytest.raises(ProviderConfigError, match="Unknown provider kind"):
        registry.register("nonexistent", "x", LocalSandboxProvider)

    class OtherSandbox(LocalSandboxProvider):
        pass

    registry.register(SANDBOX, "local", OtherSandbox, replace=True)
    assert isinstance(registry.get(SANDBOX), OtherSandbox)


def test_settings_are_read_once_at_load():
    environment = {"EIGENT_SANDBOX_PROVIDER": "container"}
    registry = ProviderRegistry(environment=lambda: environment)
    registry.load()

    environment["EIGENT_SANDBOX_PROVIDER"] = "local"
    environment["EIGENT_RUN_RECORD_BACKUP_PROVIDER"] = "anything"

    assert registry.selected(SANDBOX) == ("container",)
    assert registry.selected(RUN_RECORD_BACKUP) == ("none",)


def test_settings_are_handed_out_by_kind():
    registry = _registry(
        EIGENT_SANDBOX_PROVIDER="",
        EIGENT_SANDBOX_IMAGE="example:1",
        EIGENT_RUN_RECORD_BACKUP_PROVIDER="none",
        EIGENT_UNRELATED="x",
    )

    assert registry.settings(SANDBOX) == {
        "EIGENT_SANDBOX_PROVIDER": "",
        "EIGENT_SANDBOX_IMAGE": "example:1",
    }
    assert registry.settings(RUN_RECORD_BACKUP) == {
        "EIGENT_RUN_RECORD_BACKUP_PROVIDER": "none"
    }


def test_start_up_loads_and_reports_the_selection(monkeypatch):
    monkeypatch.setattr(registry_module, "_registry", _registry())

    assert load_providers() == {
        "sandbox": ("local",),
        "channel_adapter": (),
        "run_record_backup": ("none",),
    }


def test_start_up_fails_on_a_wrong_setting(monkeypatch):
    monkeypatch.setattr(
        registry_module,
        "_registry",
        _registry(EIGENT_SANDBOX_PROVIDER="missing"),
    )

    with pytest.raises(ProviderConfigError, match="EIGENT_SANDBOX_PROVIDER"):
        load_providers()
