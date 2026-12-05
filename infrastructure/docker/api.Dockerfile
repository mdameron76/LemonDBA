# LemonDBA API. Build context: repository root.
FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.13.7 /uv /usr/local/bin/uv
ENV PYTHONUNBUFFERED=1 UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy UV_PYTHON_DOWNLOADS=never

WORKDIR /app
# Dependencies first, from the lock file, so source edits do not reinstall them.
COPY apps/api/pyproject.toml apps/api/uv.lock apps/api/README.md ./
RUN uv sync --frozen --no-dev --no-install-project
COPY apps/api/src ./src
RUN uv sync --frozen --no-dev

RUN useradd --system --uid 10001 lemondba \
 && mkdir -p /data && chown lemondba /data
USER lemondba

ENV PATH="/app/.venv/bin:$PATH" LEMONDBA_DATA_DIR=/data
EXPOSE 8400
HEALTHCHECK --interval=10s --timeout=4s --start-period=20s --retries=6 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8400/api/v1/ready', timeout=3)"

# 0.0.0.0 inside the container only; docker-compose.yml publishes the port on 127.0.0.1.
CMD ["uvicorn", "lemondba.api.app:app_factory", "--factory", "--host", "0.0.0.0", "--port", "8400"]
