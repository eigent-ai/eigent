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

from app.auth.brain_access import AccessTokenAuth
from app.auth.interface import NoneAuth
from app.file_access import LocalFileAccess, UploadFileAccess
from app.provider_registry import (
    AUTH,
    CHANNEL_ADAPTER,
    PROVIDER_MODULES_SETTING,
    SANDBOX,
    STORAGE,
    ProviderConfigError,
    ProviderRegistry,
    load_providers,
    registry as registry_module,
)

SANDBOX_MODULE = """
    from app.hands.cluster_interface import IHandsCluster


    class NewFileSandbox(IHandsCluster):
        async def acquire(
            self, resource_type, session_id, tenant_id="default", **kwargs
        ):
            return {"endpoint": "new-file"}

        async def release(self, session_id):
            return None

        async def health(self):
            return {"ok": True}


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
        "auth": ("none",),
        "storage": ("local",),
        "sandbox": (),
        "channel_adapter": (),
    }
    assert registry.names(AUTH) == ("access_token", "none")
    assert registry.names(STORAGE) == ("local", "upload")
    assert not registry.is_configured(AUTH)
    assert registry.get(SANDBOX) is None
    assert registry.get_all(CHANNEL_ADAPTER) == ()


def test_built_in_providers_are_the_existing_classes(tmp_path):
    registry = _registry()

    assert isinstance(registry.get(AUTH), NoneAuth)
    assert isinstance(
        registry.create(AUTH, "access_token", token="secret"), AccessTokenAuth
    )
    local = registry.create(STORAGE, workspace_root=str(tmp_path))
    assert isinstance(local, LocalFileAccess)
    assert local.workspace_root == tmp_path
    assert isinstance(
        registry.create(STORAGE, "upload", workspace_root=str(tmp_path)),
        UploadFileAccess,
    )


def test_a_setting_selects_a_built_in_provider():
    registry = _registry(EIGENT_STORAGE_PROVIDER=" Upload ")

    assert registry.is_configured(STORAGE)
    assert registry.selected(STORAGE) == ("upload",)
    assert isinstance(registry.get(STORAGE), UploadFileAccess)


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
    assert registry.selected(AUTH) == ("none",)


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
    registry = _registry(EIGENT_STORAGE_PROVIDER="objects")

    with pytest.raises(ProviderConfigError) as error:
        registry.get(STORAGE)

    message = str(error.value)
    assert "EIGENT_STORAGE_PROVIDER" in message
    assert "local, upload" in message
    assert PROVIDER_MODULES_SETTING in message
    with pytest.raises(ProviderConfigError):
        registry.check()


def test_one_provider_kinds_refuse_a_list():
    registry = _registry(EIGENT_STORAGE_PROVIDER="local,upload")

    with pytest.raises(ProviderConfigError, match="one provider name"):
        registry.selected(STORAGE)


def test_a_module_that_cannot_be_imported_stops_every_later_use():
    registry = _registry(
        EIGENT_PROVIDER_MODULES="eigent_test_module_that_does_not_exist"
    )

    with pytest.raises(ProviderConfigError, match="Cannot load"):
        registry.load()
    # The built-in default must not be used once the settings are wrong.
    with pytest.raises(ProviderConfigError, match="Cannot load"):
        registry.get(AUTH)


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

    with pytest.raises(ProviderConfigError, match="IHandsCluster"):
        registry.get(SANDBOX)


def test_registration_refuses_duplicates_and_bad_names():
    registry = _registry()
    registry.load()

    with pytest.raises(ProviderConfigError, match="already registered"):
        registry.register(AUTH, "none", NoneAuth)
    with pytest.raises(ProviderConfigError, match="Invalid"):
        registry.register(AUTH, "Not A Name", NoneAuth)
    with pytest.raises(ProviderConfigError, match="Unknown provider kind"):
        registry.register("nonexistent", "x", NoneAuth)

    class OtherAuth(NoneAuth):
        pass

    registry.register(AUTH, "none", OtherAuth, replace=True)
    assert isinstance(registry.get(AUTH), OtherAuth)


def test_settings_are_read_once_at_load():
    environment = {"EIGENT_STORAGE_PROVIDER": "upload"}
    registry = ProviderRegistry(environment=lambda: environment)
    registry.load()

    environment["EIGENT_STORAGE_PROVIDER"] = "local"
    environment["EIGENT_SANDBOX_PROVIDER"] = "anything"

    assert registry.selected(STORAGE) == ("upload",)
    assert registry.selected(SANDBOX) == ()


def test_settings_are_handed_out_by_kind():
    registry = _registry(
        EIGENT_SANDBOX_PROVIDER="",
        EIGENT_SANDBOX_IMAGE="example:1",
        EIGENT_STORAGE_PROVIDER="local",
        EIGENT_UNRELATED="x",
    )

    assert registry.settings(SANDBOX) == {
        "EIGENT_SANDBOX_PROVIDER": "",
        "EIGENT_SANDBOX_IMAGE": "example:1",
    }
    assert registry.settings(STORAGE) == {"EIGENT_STORAGE_PROVIDER": "local"}


def test_start_up_loads_and_reports_the_selection(monkeypatch):
    monkeypatch.setattr(registry_module, "_registry", _registry())

    assert load_providers() == {
        "auth": ("none",),
        "storage": ("local",),
        "sandbox": (),
        "channel_adapter": (),
    }


def test_start_up_fails_on_a_wrong_setting(monkeypatch):
    monkeypatch.setattr(
        registry_module,
        "_registry",
        _registry(EIGENT_SANDBOX_PROVIDER="missing"),
    )

    with pytest.raises(ProviderConfigError, match="EIGENT_SANDBOX_PROVIDER"):
        load_providers()
