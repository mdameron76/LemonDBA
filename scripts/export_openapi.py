"""Regenerate docs/api/openapi.json from the application.

    uv run --project apps/api python scripts/export_openapi.py

A unit test fails when the committed document and the application disagree.
"""

from __future__ import annotations

import json
from pathlib import Path

from lemondba.api.app import create_app

TARGET = Path(__file__).resolve().parents[1] / "docs" / "api" / "openapi.json"


def main() -> None:
    document = json.dumps(create_app().openapi(), indent=2, sort_keys=True) + "\n"
    TARGET.write_text(document, encoding="utf-8", newline="\n")
    print(f"wrote {TARGET}")


if __name__ == "__main__":
    main()
