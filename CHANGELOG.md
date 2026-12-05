# Changelog

All notable changes are recorded here. The format follows Keep a Changelog; the project
uses semantic versioning once it reaches 0.1.0.

## [Unreleased]

### Added

- Peel: connector interface and a PostgreSQL 14+ connector with eleven fixed, read-only
  diagnostic templates.
- Zest: tool registry, policy engine, tool executor and deterministic rules for blocking
  chains (followed to the root blocker), long transactions and connection pressure.
- Pulp: evidence records with content hashes, redaction of statement literals and secrets,
  claim verification and evidence-sufficiency confidence labels.
- Squeeze: Lemonade inference provider, strict local-model policy, tool-calling probe and
  per-call metrics. A test-only mock provider, disabled by default and labelled in output.
- Juice: bounded investigation engine with time, iteration, tool-call and token limits,
  cancellation, and a deterministic result when no local model is usable.
- HTTP API v1 with a Server-Sent Events timeline; SQLite store with Alembic migrations.
- Web console: Command Center, Database Fleet, Investigations, Investigation Workspace,
  Model Benchmarking and AI Runtime.
- Synthetic PostgreSQL demo database and Scenario A (live lock blocking).
- Docker Compose stack, demo scripts for PowerShell and Bash, GitHub Actions CI.

### Known limitations

- Inference has been exercised against a live Lemonade server with one model on one
  CPU-class Windows machine only.
- No authentication; localhost only.
