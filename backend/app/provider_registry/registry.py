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

"""One place where the Brain's replaceable parts are registered and chosen.

Each kind of provider has an interface, a setting that names the provider to
use, and a default. A provider lives in a module that defines::

    def register_providers(registry):
        registry.register("sandbox", "my-sandbox", MySandbox)

The built-in modules are listed in ``BUILTIN_PROVIDER_MODULES``. Any other
importable module is added by naming it in ``EIGENT_PROVIDER_MODULES``, so a
provider in a new file needs no change to an existing one.

Settings are read once, from the environment the Brain was started with. A
Task, a request or a saved connector value cannot change which provider runs.
"""

from __future__ import annotations

import importlib
import logging
import os
import re
import threading
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from typing import Any

logger = logging.getLogger("provider_registry")

PROVIDER_MODULES_SETTING = "EIGENT_PROVIDER_MODULES"

BUILTIN_PROVIDER_MODULES: tuple[str, ...] = (
    "app.provider_registry.builtin",
    "app.hands.sandbox",
    "app.run_journal.backup",
)

ProviderFactory = Callable[..., Any]

_NAME = re.compile(r"[a-z0-9][a-z0-9_.-]{0,63}")
_MODULE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)*")


class ProviderConfigError(ValueError):
    """A provider setting names something the Brain cannot use."""


@dataclass(frozen=True, slots=True)
class ProviderKind:
    """One replaceable part of the Brain."""

    name: str
    interface: str
    """``module:Class`` every provider of this kind must implement."""
    setting: str
    """Names the provider to use; a comma-separated list if ``multiple``."""
    settings_prefix: str
    """Settings that start with this belong to the kind's providers."""
    default: str | None = None
    """Used when the setting is empty. None means no provider."""
    multiple: bool = False


AUTH = ProviderKind(
    name="auth",
    interface="app.auth.interface:IAuthProvider",
    setting="EIGENT_AUTH_PROVIDER",
    settings_prefix="EIGENT_AUTH_",
    default="none",
)
STORAGE = ProviderKind(
    name="storage",
    interface="app.file_access.interface:IFileAccess",
    setting="EIGENT_STORAGE_PROVIDER",
    settings_prefix="EIGENT_STORAGE_",
    default="local",
)
SANDBOX = ProviderKind(
    name="sandbox",
    interface="app.hands.sandbox_interface:ISandboxProvider",
    setting="EIGENT_SANDBOX_PROVIDER",
    settings_prefix="EIGENT_SANDBOX_",
    default="local",
)
CHANNEL_ADAPTER = ProviderKind(
    name="channel_adapter",
    interface="app.channels.interface:IChannelAdapter",
    setting="EIGENT_CHANNEL_ADAPTERS",
    settings_prefix="EIGENT_CHANNEL_",
    multiple=True,
)

RUN_RECORD_BACKUP = ProviderKind(
    name="run_record_backup",
    interface="app.run_journal.backup:IRunRecordBackup",
    setting="EIGENT_RUN_RECORD_BACKUP_PROVIDER",
    settings_prefix="EIGENT_RUN_RECORD_BACKUP_",
    default="none",
)

PROVIDER_KINDS: tuple[ProviderKind, ...] = (
    AUTH,
    STORAGE,
    SANDBOX,
    CHANNEL_ADAPTER,
    RUN_RECORD_BACKUP,
)


def _startup_environment() -> Mapping[str, str]:
    # Importing the module loads the Brain's env files into the process
    # environment, so a setting written there counts as well.
    import app.component.environment  # noqa: F401

    return os.environ


def _split(raw: str | None) -> tuple[str, ...]:
    return tuple(
        part.strip() for part in (raw or "").split(",") if part.strip()
    )


class ProviderRegistry:
    def __init__(
        self,
        *,
        environment: Callable[[], Mapping[str, str]] | None = None,
        builtin_modules: tuple[str, ...] = BUILTIN_PROVIDER_MODULES,
    ) -> None:
        self._read_environment = environment or _startup_environment
        self._builtin_modules = builtin_modules
        self._lock = threading.RLock()
        self._kinds = {kind.name: kind for kind in PROVIDER_KINDS}
        self._factories: dict[str, dict[str, ProviderFactory]] = {
            name: {} for name in self._kinds
        }
        self._instances: dict[tuple[str, str], Any] = {}
        self._settings: dict[str, str] | None = None
        self._modules: tuple[str, ...] = ()
        self._load_error: ProviderConfigError | None = None

    # -- registration -----------------------------------------------------

    def kind(self, kind: ProviderKind | str) -> ProviderKind:
        name = kind.name if isinstance(kind, ProviderKind) else kind
        found = self._kinds.get(name)
        if found is None:
            raise ProviderConfigError(
                f"Unknown provider kind {name!r}. Kinds: "
                f"{', '.join(sorted(self._kinds))}"
            )
        return found

    def register(
        self,
        kind: ProviderKind | str,
        name: str,
        factory: ProviderFactory,
        *,
        replace: bool = False,
    ) -> None:
        """Add a provider. ``factory(**options)`` builds one instance."""

        resolved = self.kind(kind)
        if not isinstance(name, str) or not _NAME.fullmatch(name):
            raise ProviderConfigError(
                f"Invalid {resolved.name} provider name {name!r}: use lower "
                "case letters, digits, '.', '_' or '-'"
            )
        if not callable(factory):
            raise ProviderConfigError(
                f"The factory of {resolved.name} provider {name!r} is not "
                "callable"
            )
        with self._lock:
            factories = self._factories[resolved.name]
            if name in factories and not replace:
                raise ProviderConfigError(
                    f"A {resolved.name} provider named {name!r} is already "
                    "registered"
                )
            factories[name] = factory
            self._instances.pop((resolved.name, name), None)

    # -- loading ----------------------------------------------------------

    def load(self) -> None:
        """Read the settings and load the provider modules, once.

        The Brain calls this at start, so a wrong setting stops it there
        instead of at the first Task.
        """

        with self._lock:
            if self._load_error is not None:
                raise self._load_error
            if self._settings is not None:
                return
            environment = self._read_environment()
            prefixes = tuple(
                kind.settings_prefix for kind in self._kinds.values()
            )
            self._settings = {
                key: value
                for key, value in environment.items()
                if key == PROVIDER_MODULES_SETTING or key.startswith(prefixes)
            }
            extra = _split(self._settings.get(PROVIDER_MODULES_SETTING))
            try:
                for module_name in (*self._builtin_modules, *extra):
                    self._load_module(module_name)
            except ProviderConfigError as error:
                self._load_error = error
                raise
            self._modules = (*self._builtin_modules, *extra)

    def _load_module(self, module_name: str) -> None:
        if not _MODULE.fullmatch(module_name):
            raise ProviderConfigError(
                f"{PROVIDER_MODULES_SETTING} holds {module_name!r}, which is "
                "not a module name"
            )
        try:
            module = importlib.import_module(module_name)
        except Exception as error:
            raise ProviderConfigError(
                f"Cannot load provider module {module_name!r}: "
                f"{type(error).__name__}: {error}"
            ) from error
        hook = getattr(module, "register_providers", None)
        if not callable(hook):
            raise ProviderConfigError(
                f"Provider module {module_name!r} does not define "
                "register_providers(registry)"
            )
        try:
            hook(self)
        except ProviderConfigError:
            raise
        except Exception as error:
            raise ProviderConfigError(
                f"Provider module {module_name!r} failed to register: "
                f"{type(error).__name__}: {error}"
            ) from error

    # -- selection --------------------------------------------------------

    def settings(self, kind: ProviderKind | str) -> dict[str, str]:
        """The start-up settings that belong to this kind's providers."""

        resolved = self.kind(kind)
        self.load()
        assert self._settings is not None
        return {
            key: value
            for key, value in self._settings.items()
            if key.startswith(resolved.settings_prefix)
        }

    def is_configured(self, kind: ProviderKind | str) -> bool:
        """Whether the kind's setting was given, instead of defaulted."""

        resolved = self.kind(kind)
        return bool(self.settings(resolved).get(resolved.setting, "").strip())

    def names(self, kind: ProviderKind | str) -> tuple[str, ...]:
        resolved = self.kind(kind)
        self.load()
        with self._lock:
            return tuple(sorted(self._factories[resolved.name]))

    def selected(self, kind: ProviderKind | str) -> tuple[str, ...]:
        """The provider names the settings choose, checked against the registry."""

        resolved = self.kind(kind)
        raw = self.settings(resolved).get(resolved.setting, "")
        chosen = tuple(name.lower() for name in _split(raw))
        if not resolved.multiple and len(chosen) > 1:
            raise ProviderConfigError(
                f"{resolved.setting} takes one provider name, got {raw!r}"
            )
        if not chosen and resolved.default is not None:
            chosen = (resolved.default,)
        registered = self.names(resolved)
        for name in chosen:
            if name not in registered:
                raise ProviderConfigError(
                    f"{resolved.setting} names {name!r}, which is not a "
                    f"registered {resolved.name} provider. Registered: "
                    f"{', '.join(registered) or 'none'}. A provider in "
                    f"another module must be listed in "
                    f"{PROVIDER_MODULES_SETTING}."
                )
        return tuple(dict.fromkeys(chosen))

    def create(
        self,
        kind: ProviderKind | str,
        name: str | None = None,
        **options: Any,
    ) -> Any:
        """Build a new provider: the selected one unless ``name`` is given."""

        resolved = self.kind(kind)
        if name is None:
            chosen = self.selected(resolved)
            if len(chosen) != 1:
                raise ProviderConfigError(
                    f"{resolved.setting} selects {len(chosen)} "
                    f"{resolved.name} providers; name the one to build"
                )
            name = chosen[0]
        self.load()
        with self._lock:
            factory = self._factories[resolved.name].get(name)
        if factory is None:
            raise ProviderConfigError(
                f"No {resolved.name} provider named {name!r} is registered"
            )
        provider = factory(**options)
        interface = _resolve_interface(resolved)
        if not isinstance(provider, interface):
            raise ProviderConfigError(
                f"{resolved.name} provider {name!r} does not implement "
                f"{interface.__name__}"
            )
        return provider

    def get(self, kind: ProviderKind | str) -> Any | None:
        """The selected provider, built once and shared. None if none."""

        resolved = self.kind(kind)
        if resolved.multiple:
            raise ProviderConfigError(
                f"{resolved.name} can have several providers; use get_all()"
            )
        providers = self.get_all(resolved)
        return providers[0] if providers else None

    def get_all(self, kind: ProviderKind | str) -> tuple[Any, ...]:
        """Every selected provider of the kind, built once and shared."""

        resolved = self.kind(kind)
        providers = []
        for name in self.selected(resolved):
            with self._lock:
                key = (resolved.name, name)
                if key not in self._instances:
                    self._instances[key] = self.create(resolved, name)
                providers.append(self._instances[key])
        return tuple(providers)

    def check(self) -> dict[str, tuple[str, ...]]:
        """Validate every setting; return the selection of each kind."""

        return {
            kind.name: self.selected(kind) for kind in self._kinds.values()
        }

    def modules(self) -> tuple[str, ...]:
        self.load()
        return self._modules


def _resolve_interface(kind: ProviderKind) -> type:
    module_name, _, attribute = kind.interface.partition(":")
    return getattr(importlib.import_module(module_name), attribute)


_registry = ProviderRegistry()


def get_provider_registry() -> ProviderRegistry:
    """The Brain's registry."""

    return _registry


def load_providers() -> dict[str, tuple[str, ...]]:
    """Load and validate the Brain's providers; called once at start."""

    registry = get_provider_registry()
    registry.load()
    selection = registry.check()
    logger.info(
        "Providers selected: %s",
        ", ".join(
            f"{kind}={'+'.join(names) or 'none'}"
            for kind, names in selection.items()
        ),
    )
    return selection
