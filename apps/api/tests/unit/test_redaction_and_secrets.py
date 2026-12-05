from __future__ import annotations

import pytest

from lemondba.core.errors import SecretResolutionError
from lemondba.security.redaction import (
    redact_rows,
    redact_secrets,
    redact_sql_literals,
)
from lemondba.security.secrets import resolve_secret, validate_secret_ref


def test_string_and_numeric_literals_are_replaced() -> None:
    sql = "SELECT * FROM users WHERE email = 'jane@example.test' AND age > 41 AND score = 9.5"
    assert redact_sql_literals(sql) == (
        "SELECT * FROM users WHERE email = ? AND age > ? AND score = ?"
    )


def test_identifiers_and_bind_parameters_survive() -> None:
    sql = "SELECT t1.col2 FROM table1 t1 WHERE id = $1 AND x = 5"
    assert redact_sql_literals(sql) == "SELECT t1.col2 FROM table1 t1 WHERE id = $1 AND x = ?"


def test_escaped_quotes_and_dollar_quoting() -> None:
    assert redact_sql_literals("SELECT 'it''s a secret', $tag$card 4111$tag$") == "SELECT ?, ?"


def test_literal_cut_off_by_truncation_does_not_leak() -> None:
    truncated = "UPDATE accounts SET note = 'customer SSN is 123-45-67"
    assert redact_sql_literals(truncated) == "UPDATE accounts SET note = ?"


def test_connection_strings_and_assignments_are_masked() -> None:
    text = "failed: postgresql://app:hunter2@db:5432/x password=hunter2 api_key: abc123"
    cleaned = redact_secrets(text)
    assert "hunter2" not in cleaned
    assert "abc123" not in cleaned
    assert "postgresql://app:[REDACTED]@db:5432/x" in cleaned


def test_only_query_text_columns_lose_their_literals() -> None:
    rows = [{"query": "SELECT 'x' FROM t WHERE id = 7", "application_name": "billing 2"}]
    cleaned, changed = redact_rows(rows)
    assert cleaned[0]["query"] == "SELECT ? FROM t WHERE id = ?"
    assert cleaned[0]["application_name"] == "billing 2"
    assert changed == 1


@pytest.mark.parametrize("ref", ["AWS_SECRET_ACCESS_KEY", "PATH", "lemondba_secret_x", ""])
def test_secret_refs_outside_the_namespace_are_refused(ref: str) -> None:
    """Otherwise the target API could read any environment variable as a 'password'."""
    with pytest.raises(SecretResolutionError):
        validate_secret_ref(ref)


def test_secret_is_read_from_the_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LEMONDBA_SECRET_UNIT", "s3cret")
    assert resolve_secret("LEMONDBA_SECRET_UNIT") == "s3cret"
    with pytest.raises(SecretResolutionError):
        resolve_secret("LEMONDBA_SECRET_MISSING")


def test_log_records_are_json_and_redacted() -> None:
    import json
    import logging

    from lemondba.core.logging import JsonFormatter

    record = logging.makeLogRecord(
        {
            "name": "lemondba.test",
            "levelname": "ERROR",
            "msg": "connect failed: postgresql://app:hunter2@db/x",
            "investigation": "inq_1",
        }
    )
    payload = json.loads(JsonFormatter().format(record))
    assert payload["level"] == "ERROR" and payload["investigation"] == "inq_1"
    assert "hunter2" not in payload["message"]
