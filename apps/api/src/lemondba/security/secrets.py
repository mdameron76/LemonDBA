"""Secret references.

LemonDBA never stores database passwords. A target stores a *reference* and the secret is
resolved from the process environment (or a mounted secrets directory) each time a
connection is opened.

References are restricted to the `LEMONDBA_SECRET_` namespace. Without that restriction the
connection API could be abused to read an unrelated environment variable (for example a
cloud credential) and send it as a "password" to an attacker-controlled host.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

from lemondba.core.errors import SecretResolutionError

SECRET_REF_PATTERN = re.compile(r"^LEMONDBA_SECRET_[A-Z0-9_]{1,64}$")
SECRETS_DIR = Path(os.environ.get("LEMONDBA_SECRETS_DIR", "/run/secrets"))


def validate_secret_ref(ref: str) -> str:
    if not SECRET_REF_PATTERN.fullmatch(ref):
        raise SecretResolutionError(
            "secret_ref must match LEMONDBA_SECRET_<NAME> (upper-case letters, digits, underscore)"
        )
    return ref


def resolve_secret(ref: str) -> str:
    """Return the secret value for a reference, from the environment or a secrets file."""
    validate_secret_ref(ref)
    value = os.environ.get(ref)
    if value:
        return value
    candidate = SECRETS_DIR / ref
    if candidate.is_file():
        return candidate.read_text(encoding="utf-8").strip()
    raise SecretResolutionError(
        f"secret {ref} is not set; provide it as an environment variable or a file in "
        f"{SECRETS_DIR.as_posix()}"
    )


def secret_available(ref: str) -> bool:
    try:
        resolve_secret(ref)
    except SecretResolutionError:
        return False
    return True
