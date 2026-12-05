"""Error types shared across components."""

from __future__ import annotations

from typing import Literal


class LemonDBAError(Exception):
    """Base class for expected, reportable failures."""


class ConnectorError(LemonDBAError):
    """The monitored database could not be reached or the diagnostic failed."""


class DiagnosticTimeout(ConnectorError):
    """A diagnostic statement exceeded its execution limit and was cancelled."""


class CapabilityError(LemonDBAError):
    """An operation is not available for this engine, version or permission level.

    Connectors raise this instead of returning an empty success, so that "we could not
    look" is never mistaken for "we looked and found nothing".
    """

    def __init__(
        self, operation: str, reason: str, kind: Literal["unsupported", "unauthorized"]
    ) -> None:
        super().__init__(f"{operation}: {reason}")
        self.operation = operation
        self.reason = reason
        self.kind = kind


class PolicyDenied(LemonDBAError):
    """The policy engine refused a diagnostic tool invocation."""

    def __init__(self, code: str, reason: str) -> None:
        super().__init__(f"{code}: {reason}")
        self.code = code
        self.reason = reason


class SecretResolutionError(LemonDBAError):
    """A secret reference is malformed or the secret is not available."""


class InferenceError(LemonDBAError):
    """The inference provider returned an error."""


class InferenceUnavailable(InferenceError):
    """No usable local model: server down, no model, policy refusal or failed capability probe."""

    def __init__(self, code: str, reason: str) -> None:
        super().__init__(reason)
        self.code = code
        self.reason = reason
