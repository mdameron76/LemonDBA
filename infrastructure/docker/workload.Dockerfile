# Synthetic scenario generator for the demo database (see demo/workloads).
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 PIP_NO_CACHE_DIR=1 PIP_DISABLE_PIP_VERSION_CHECK=1
RUN pip install "psycopg[binary]==3.3.9" \
 && useradd --system --uid 10002 workload
WORKDIR /app
COPY demo/workloads/lemondba_demo ./lemondba_demo
USER workload
ENTRYPOINT ["python", "-m", "lemondba_demo"]
