from __future__ import annotations

from lemondba.core.errors import ConnectorError
from lemondba.peel.base import Connector, ConnectorLimits, TargetConfig
from lemondba.peel.postgres import PostgresConnector
from lemondba.security.secrets import resolve_secret

_CONNECTORS: dict[str, type[Connector]] = {PostgresConnector.engine: PostgresConnector}


def register_connector(connector: type[Connector]) -> None:
    _CONNECTORS[connector.engine] = connector


def supported_engines() -> list[str]:
    return sorted(_CONNECTORS)


def build_connector(target: TargetConfig, limits: ConnectorLimits) -> Connector:
    connector = _CONNECTORS.get(target.engine)
    if connector is None:
        raise ConnectorError(f"no connector is implemented for engine '{target.engine}'")
    return connector(target, resolve_secret(target.secret_ref), limits)
