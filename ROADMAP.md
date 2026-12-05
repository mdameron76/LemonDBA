# Roadmap

The detailed plan, with what is verified and what is not, is in
[docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md). In short:

| Phase | Theme | State |
| --- | --- | --- |
| 0 | Foundation: scaffold, research, decisions | Done |
| 1 | Vertical slice: PostgreSQL, blocking diagnostics, evidence, bounded investigation, Scenario A | In progress. Needs a run with a real model on Lemonade to close |
| 2 | Depth: Seed knowledge graph, scenarios B to E, execution plans, benchmark suite | Planned |
| 3 | Breadth: SQL Server and MySQL connectors, MCP server (off by default), end-to-end UI tests | Planned |
| 4 | Hardening: authentication, PostgreSQL application store, release packaging | Planned |

Principles that will not change: local-first, read-only by default, evidence before
conclusions, humans approve changes, nothing fabricated.
