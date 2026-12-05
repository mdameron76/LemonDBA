# Architecture decision records

Short records of decisions that shape the codebase. Each states the context, the decision
and its consequences. Supersede a record with a new one rather than rewriting history.

## 0001. One Python distribution, not a package per component

**Context.** The specification names six components. Splitting each into its own
distribution would create packaging overhead and several near-empty packages at this stage.

**Decision.** A single distribution, `lemondba`, with one subpackage per component
(`peel`, `zest`, `pulp`, `squeeze`, `juice`) plus `security`, `store`, `core` and `api`.
Dependencies point one way: `api` -> `juice` -> `squeeze`/`zest`/`pulp` -> `peel` -> `core`.

**Consequences.** Simple builds and imports. Component boundaries are kept by convention
and review rather than by packaging; a split remains possible later.

## 0002. Lemonade through the OpenAI SDK, as a system-wide server; no agent framework

**Context.** Lemonade exposes an OpenAI-compatible API. AMD also publishes GAIA, an agent
framework, and a pattern for embedding the Lemonade daemon inside an application.

**Decision.** Use the official OpenAI Python SDK pointed only at Lemonade. Expect Lemonade
to be installed and run by the user on the host. Write the investigation loop ourselves as
an explicit state machine.

**Consequences.** The loop's limits, policy checks and evidence handling are in our own
small, testable code rather than inside a framework. Users manage Lemonade themselves.
The SDK's HTTP transport is `httpx2`, so the provider and its tests use `httpx2`.

## 0003. Tools, not SQL

**Context.** Letting a model write SQL is the obvious design and the dangerous one.
Keyword filtering of model-written SQL is not a reliable control.

**Decision.** The model can only request named tools with typed parameters. A tool maps to
a connector `Operation`; the connector owns a fixed, single-statement template for it.
A policy engine authorises every request, and one executor runs it and records evidence.

**Consequences.** Diagnostics are limited to what has been templated. In exchange, the
set of statements that can reach a monitored database is finite, reviewable and tested,
and prompt injection has nothing harmful to steer the model towards.

## 0004. Secrets by reference in a restricted namespace

**Decision.** A target stores `secret_ref`, which must match `LEMONDBA_SECRET_<NAME>`, and
is resolved from the environment or `/run/secrets` when connecting.

**Consequences.** No credential is ever in the store or the API. Restricting the namespace
stops the target API from being used to read arbitrary environment variables as a
"password". Users need to supply secrets through their deployment, which is slightly less
convenient than a password field.

## 0005. Role privileges are the read-only boundary

**Context.** Testing against PostgreSQL showed that a session can switch a read-only
transaction back to read-write before its first query, and that every role can create
temporary tables by default.

**Decision.** Document and test the monitoring role's privileges as the boundary. Keep
read-only transaction mode, timeouts and row limits as additional guards. Templates must
be single statements (checked when a template is constructed).

**Consequences.** Security depends on the role being created as documented; LemonDBA
reports whether read-only mode is active but cannot prove a role is least-privileged.

## 0006. Synchronous psycopg in worker threads

**Context.** psycopg's asyncio mode needs a non-default event loop on Windows.

**Decision.** Use psycopg synchronously inside `asyncio.to_thread`, with a client-side
deadline that cancels the statement on the server.

**Consequences.** Identical behaviour on Windows and Linux. One thread per in-flight
diagnostic, bounded by the per-database concurrency limit.

## 0007. Server-Sent Events for the live timeline

**Decision.** Timeline events are persisted, then published on an in-process bus. The SSE
endpoint replays stored events after a sequence number and then follows live.

**Consequences.** Reconnecting clients miss nothing; no WebSocket infrastructure. A single
API process is assumed; multiple workers would need a shared bus.

## 0008. SQLite application store

**Decision.** SQLAlchemy 2 (async) on SQLite in WAL mode, with Alembic migrations from the
first table. No SQLite-specific SQL in application code.

**Consequences.** Zero-setup local operation. Moving to PostgreSQL is a configuration and
testing task, not a rewrite.

## 0009. Confidence is a label derived from evidence, not a number

**Decision.** Confidence is one of `well_supported`, `partially_supported`, `conflicting`,
`insufficient_evidence`, computed from citation validity, the verification pass and
agreement with deterministic rule findings. A rule finding and a root cause are treated as
the same observation when they cite the same evidence or the same diagnostic.

**Consequences.** No fabricated probabilities. The basis for each label is stored and
shown.

## 0010. A model verifier cannot, alone, discard a root cause that a rule corroborates

**Context.** With a real 4B model, the investigation named the correct blocking session
with valid citations, and then the same model's verification pass rejected the claim
because the evidence "does not explicitly state" the cause. The result was reported as
insufficient evidence although the deterministic blocking rule had found the same session.

**Decision.** The model verifier can still only lower a claim. But when it is the only
check that rejects a root cause (citations resolve, named sessions occur in the cited
evidence) and a deterministic rule names the same blocking session from the same evidence
or diagnostic, the root cause is kept, marked as disputed, and rated no higher than
`partially_supported`. Without that corroboration the rejection stands and the root cause
is withheld.

**Consequences.** A weak verifier model no longer erases a correct, rule-backed result.
The corroboration test is strict (the root cause must name the session), so it applies
only where a rule exists; today that is lock blocking.
