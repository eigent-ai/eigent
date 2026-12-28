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
"""Check access tokens that a sign-in service signs for each person.

With ``EIGENT_BRAIN_AUTH_PROVIDER=signed_token`` a standalone Brain accepts a
signed token (a JWT) in ``X-Eigent-Brain-Token`` in place of the one shared
``EIGENT_BRAIN_ACCESS_TOKEN``. The Brain holds public keys only, from a file
or from an address that serves them, so it checks a token without calling the
service that signed it. The token says who is calling.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import httpx
import jwt
from cryptography.hazmat.primitives.serialization import load_pem_public_key
from starlette.datastructures import Headers

from app.auth.brain_access import BRAIN_ACCESS_TOKEN_HEADER
from app.auth.interface import AuthRefused, IAuthProvider
from app.auth.local_control import _is_loopback as is_loopback_host
from app.auth.providers import BRAIN_AUTH_PROVIDER_ENV

logger = logging.getLogger("brain_access")

TOKEN_ISSUER_ENV = "EIGENT_BRAIN_TOKEN_ISSUER"
TOKEN_AUDIENCE_ENV = "EIGENT_BRAIN_TOKEN_AUDIENCE"
TOKEN_KEYS_FILE_ENV = "EIGENT_BRAIN_TOKEN_KEYS_FILE"
TOKEN_KEYS_URL_ENV = "EIGENT_BRAIN_TOKEN_KEYS_URL"
TOKEN_ALGORITHMS_ENV = "EIGENT_BRAIN_TOKEN_ALGORITHMS"
TOKEN_CLAIMS_ENV = "EIGENT_BRAIN_TOKEN_CLAIMS"

# Identity field -> the claim that carries it. EIGENT_BRAIN_TOKEN_CLAIMS
# renames any of them, for example "tenant_id=tid,role=groups".
DEFAULT_CLAIMS = {
    "user_id": "sub",
    "tenant_id": "tenant_id",
    "role": "role",
    "channel": "channel",
}
_REQUIRED_FIELDS = ("user_id", "tenant_id")

# Signatures that are checked with a public key. A shared-secret algorithm
# would need the signing secret on every Brain.
PUBLIC_KEY_ALGORITHMS = (
    "ES256",
    "ES384",
    "ES512",
    "EdDSA",
    "PS256",
    "PS384",
    "PS512",
    "RS256",
    "RS384",
    "RS512",
)
_PUBLIC_KEY_TYPES = {"EC", "OKP", "RSA"}

_CLOCK_SKEW_SECONDS = 30
_FETCH_TIMEOUT_SECONDS = 5.0
# Keys are read again after this long, so one that was withdrawn stops
# working, and at once when a token names a key that is not known yet.
_KEYS_MAX_AGE_SECONDS = 300.0
_KEYS_RETRY_SECONDS = 10.0
# How long the last keys stay in use while they cannot be read again.
_KEYS_STALE_LIMIT_SECONDS = 3600.0
_MAX_ID_LENGTH = 255


@dataclass(frozen=True)
class _Key:
    key: Any
    # The one algorithm a key declares, when it declares one.
    algorithm: str | None = None


_Keys = dict[str | None, _Key]


def _keys_from_jwks(data: Any) -> _Keys:
    """Read the signature-checking public keys of a JWK or a JWK Set."""

    entries = data.get("keys", [data]) if isinstance(data, dict) else None
    if not isinstance(entries, list):
        raise ValueError("not a JSON Web Key Set")
    keys: _Keys = {}
    for entry in entries:
        if not isinstance(entry, dict):
            continue
        if entry.get("kty") not in _PUBLIC_KEY_TYPES:
            continue
        if "d" in entry:
            raise ValueError("the key set holds a private key")
        if entry.get("use") not in (None, "sig"):
            continue
        algorithm = entry.get("alg")
        if algorithm is not None and algorithm not in PUBLIC_KEY_ALGORITHMS:
            continue
        try:
            key = jwt.PyJWK.from_dict(entry).key
        except jwt.PyJWTError:
            continue
        kid = entry.get("kid")
        keys[kid if isinstance(kid, str) and kid else None] = _Key(
            key, algorithm
        )
    if not keys:
        raise ValueError("no public key to check signatures with")
    return keys


def _load_keys_file(path: Path) -> _Keys:
    raw = path.read_bytes()
    if raw.lstrip().startswith(b"-----BEGIN"):
        # Refuses a private key.
        return {None: _Key(load_pem_public_key(raw))}
    return _keys_from_jwks(json.loads(raw))


def _load_keys_url(url: str) -> _Keys:
    response = httpx.get(
        url, timeout=_FETCH_TIMEOUT_SECONDS, follow_redirects=False
    )
    response.raise_for_status()
    return _keys_from_jwks(response.json())


def _select_key(keys: _Keys, kid: str | None) -> _Key | None:
    if kid is not None and kid in keys:
        return keys[kid]
    # A lone key serves a token that names none, and a key without a name
    # (a PEM file) serves every token.
    if len(keys) == 1 and (kid is None or None in keys):
        return next(iter(keys.values()))
    return None


class _KeySource:
    """Public keys from a file or an address, read again as they change."""

    def __init__(
        self,
        load: Callable[[], _Keys],
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> None:
        self._load = load
        self._clock = clock
        self._lock = threading.Lock()
        self._keys: _Keys = {}
        self._loaded_at: float | None = None
        self._attempted_at: float | None = None

    @property
    def available(self) -> bool:
        return bool(self._keys)

    def _due(self, kid: str | None) -> bool:
        now = self._clock()
        if (
            self._attempted_at is not None
            and now - self._attempted_at < _KEYS_RETRY_SECONDS
        ):
            return False
        return (
            self._loaded_at is None
            or now - self._loaded_at > _KEYS_MAX_AGE_SECONDS
            or _select_key(self._keys, kid) is None
        )

    def refresh(self, kid: str | None = None) -> None:
        with self._lock:
            # Another request may have read them while this one waited.
            if not self._due(kid):
                return
            now = self._clock()
            self._attempted_at = now
            try:
                self._keys = self._load()
                self._loaded_at = now
            except Exception as error:
                logger.warning(
                    "Could not read the access token keys: %s",
                    type(error).__name__,
                )
                if (
                    self._loaded_at is not None
                    and now - self._loaded_at > _KEYS_STALE_LIMIT_SECONDS
                ):
                    self._keys = {}

    async def find(self, kid: str | None) -> _Key | None:
        if self._due(kid):
            # Reading a file or an address must not hold up other requests.
            await asyncio.to_thread(self.refresh, kid)
        return _select_key(self._keys, kid)


def _usable_text(value: Any) -> bool:
    """Whether a claim can serve as an identifier.

    Identifiers end up in records and in folder names, so anything that
    could change a path is refused here.
    """

    return (
        isinstance(value, str)
        and 0 < len(value) <= _MAX_ID_LENGTH
        and value not in {".", ".."}
        and not any(
            char in "/\\" or not char.isprintable() or char.isspace()
            for char in value
        )
    )


def _required() -> AuthRefused:
    return AuthRefused(
        "brain_access_token_required",
        f"This Eigent needs an access token in {BRAIN_ACCESS_TOKEN_HEADER}.",
    )


def _invalid() -> AuthRefused:
    return AuthRefused(
        "brain_access_token_invalid",
        "The access token is not valid for this Eigent.",
    )


class SignedTokenAuth(IAuthProvider):
    """Resolve who is calling from a signed access token."""

    def __init__(
        self,
        *,
        issuer: str,
        audience: str,
        keys: _KeySource,
        algorithms: tuple[str, ...] = PUBLIC_KEY_ALGORITHMS,
        claims: Mapping[str, str] = DEFAULT_CLAIMS,
    ) -> None:
        self._issuer = issuer
        self._audience = audience
        self._keys = keys
        self._algorithms = algorithms
        self._claims = dict(claims)

    def credential_present(self, headers: Mapping[str, str]) -> bool:
        return bool(headers.get(BRAIN_ACCESS_TOKEN_HEADER))

    async def authenticate(self, scope: dict[str, Any]) -> dict[str, str]:
        token = Headers(scope["headers"]).get(BRAIN_ACCESS_TOKEN_HEADER)
        if not token:
            raise _required()
        claims = await self._checked_claims(token)
        identity: dict[str, str] = {}
        for field, claim in self._claims.items():
            value = claims.get(claim)
            if value is None and field not in _REQUIRED_FIELDS:
                continue
            if not _usable_text(value):
                raise _invalid()
            identity[field] = value
        return identity

    async def _checked_claims(self, token: str) -> dict[str, Any]:
        try:
            header = jwt.get_unverified_header(token)
        except jwt.PyJWTError:
            raise _invalid() from None
        algorithm = header.get("alg")
        kid = header.get("kid")
        if algorithm not in self._algorithms or not isinstance(
            kid, str | None
        ):
            raise _invalid()
        key = await self._keys.find(kid)
        if key is None:
            if not self._keys.available:
                raise AuthRefused(
                    "brain_access_keys_unavailable",
                    "This Eigent cannot check access tokens right now.",
                    status_code=503,
                )
            raise _invalid()
        if key.algorithm not in (None, algorithm):
            raise _invalid()
        try:
            return jwt.decode(
                token,
                key.key,
                algorithms=[algorithm],
                audience=self._audience,
                issuer=self._issuer,
                leeway=_CLOCK_SKEW_SECONDS,
                options={"require": ["exp", "iss", "aud"]},
            )
        except jwt.ExpiredSignatureError:
            raise AuthRefused(
                "brain_access_token_expired",
                "The access token has expired. Get a new one and try again.",
            ) from None
        except Exception:
            # Any other failed check, or a key that cannot do this algorithm.
            raise _invalid() from None


def _setting(name: str) -> str:
    return os.environ.get(name, "").strip()


def _algorithms_setting() -> tuple[str, ...]:
    raw = _setting(TOKEN_ALGORITHMS_ENV)
    if not raw:
        return PUBLIC_KEY_ALGORITHMS
    chosen = tuple(item.strip() for item in raw.split(",") if item.strip())
    unknown = [item for item in chosen if item not in PUBLIC_KEY_ALGORITHMS]
    if unknown or not chosen:
        raise ValueError(
            f"{TOKEN_ALGORITHMS_ENV} accepts only "
            f"{', '.join(PUBLIC_KEY_ALGORITHMS)}."
        )
    return chosen


def _claims_setting() -> dict[str, str]:
    claims = dict(DEFAULT_CLAIMS)
    for item in _setting(TOKEN_CLAIMS_ENV).split(","):
        if not item.strip():
            continue
        field, _, claim = (part.strip() for part in item.partition("="))
        if field not in claims or not claim:
            raise ValueError(
                f"{TOKEN_CLAIMS_ENV} takes field=claim pairs for "
                f"{', '.join(DEFAULT_CLAIMS)}."
            )
        claims[field] = claim
    return claims


def _key_source_setting() -> _KeySource:
    keys_file = _setting(TOKEN_KEYS_FILE_ENV)
    keys_url = _setting(TOKEN_KEYS_URL_ENV)
    if bool(keys_file) == bool(keys_url):
        raise ValueError(
            f"Set one of {TOKEN_KEYS_FILE_ENV} and {TOKEN_KEYS_URL_ENV}: "
            "where the public keys that check access tokens are."
        )
    if keys_file:
        path = Path(keys_file).expanduser()
        try:
            # A file that cannot be used should stop the start, not the
            # first request.
            _load_keys_file(path)
        except Exception as error:
            raise ValueError(
                f"{TOKEN_KEYS_FILE_ENV} is not a usable public key file "
                f"({type(error).__name__}: {error})."
            ) from None
        return _KeySource(lambda: _load_keys_file(path))
    target = urlsplit(keys_url)
    if target.scheme != "https" and not (
        target.scheme == "http" and is_loopback_host(target.hostname)
    ):
        raise ValueError(
            f"{TOKEN_KEYS_URL_ENV} must be an https address, or an http "
            "address on this computer."
        )
    return _KeySource(lambda: _load_keys_url(keys_url))


def create_provider() -> SignedTokenAuth:
    """Build the provider from its settings, or say which one is wrong."""

    issuer = _setting(TOKEN_ISSUER_ENV)
    audience = _setting(TOKEN_AUDIENCE_ENV)
    missing = [
        name
        for name, value in (
            (TOKEN_ISSUER_ENV, issuer),
            (TOKEN_AUDIENCE_ENV, audience),
        )
        if not value
    ]
    if missing:
        raise ValueError(
            f"{BRAIN_AUTH_PROVIDER_ENV}=signed_token also needs "
            f"{' and '.join(missing)}."
        )
    return SignedTokenAuth(
        issuer=issuer,
        audience=audience,
        keys=_key_source_setting(),
        algorithms=_algorithms_setting(),
        claims=_claims_setting(),
    )
