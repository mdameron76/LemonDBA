# LemonDBA API

The Python backend: FastAPI application plus the Peel, Zest, Pulp, Squeeze and Juice
components. See the repository README for the full picture.

```bash
uv sync                      # install (creates .venv, uses uv.lock)
uv run pytest                # unit tests (no database or model needed)
uv run pytest -m integration # needs: docker compose up -d demo-postgres
uv run ruff check . && uv run ruff format --check . && uv run pyright
uv run uvicorn lemondba.api.app:app_factory --factory --port 8400
```
