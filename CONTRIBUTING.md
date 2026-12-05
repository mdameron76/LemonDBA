# Contributing to LemonDBA

Thank you for considering a contribution. LemonDBA is licensed under Apache-2.0;
contributions are accepted under the same licence.

## Before you start

- For anything larger than a small fix, open an issue first so the approach can be agreed.
- Read [AGENTS.md](AGENTS.md). Its "rules that must not be broken" apply to every change,
  whoever or whatever writes it.
- Report security problems privately. See [SECURITY.md](SECURITY.md).

## Development setup

You need Docker with Compose, [uv](https://docs.astral.sh/uv/) and Node.js 22.12 or newer.
Lemonade is optional.

```bash
cd apps/api && uv sync
cd ../web && npm ci
docker compose up -d demo-postgres     # for integration tests
```

## Checks

```bash
# apps/api
uv run ruff format --check . && uv run ruff check . && uv run pyright
uv run pytest tests/unit
uv run pytest -m integration

# apps/web
npm run lint && npm run typecheck && npm test && npm run build
```

CI runs the same commands. In a pull request, say which checks you ran locally and note
anything you could not run (for example the live Lemonade tests).

## What makes a change easy to accept

- It does one thing, with tests that fail without it.
- It does not weaken a security control. If it touches one, it adds a test that tries to
  defeat it.
- It does not add a dependency without a reason and a licence check
  (`docs/third-party-licenses.md`).
- It only uses synthetic or publicly licensed data. Do not contribute code, documentation,
  schemas, queries or data taken from an employer or a customer.
- Documentation states what is implemented and verified, not what is intended.

## Adding a database connector

1. Implement `lemondba.peel.base.Connector` in `lemondba/peel/<engine>.py` with fixed
   templates. Raise `CapabilityError` for anything the engine or the role cannot do.
2. Add a container for the engine to the Compose file and integration tests equivalent to
   `tests/integration/test_postgres_connector.py`, including the write-rejection and
   privilege tests.
3. Only then list the engine as supported.

## Commit messages

Conventional-commit style prefixes (`feat`, `fix`, `docs`, `test`, `chore`) with a body
that explains why. AI-assisted commits should say so with a `Co-Authored-By` trailer.
