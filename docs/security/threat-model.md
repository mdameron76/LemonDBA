# Threat model

Scope: a single-user, local deployment as shipped (Compose stack bound to localhost,
Lemonade on the host).

## Assets

1. The monitored databases: their availability and the data in them.
2. Database credentials.
3. Diagnostic evidence, which can reveal schema, workload and identities.
4. The integrity of conclusions shown to the operator.

## Trust boundaries

| Party | Trusted? |
| --- | --- |
| Operator using the console | Yes |
| LemonDBA code and its templates | Yes |
| The local model's output | **No.** Treated as untrusted input everywhere |
| Content read from a monitored database (query text, application names, object names, comments) | **No.** Any database user can put text there |
| The Lemonade server | Trusted to run what it reports; its reports are checked, not audited |
| Other processes and users on the machine | Out of scope |

## Threats and controls

### T1. The model is induced to damage or exfiltrate from a database

*Vector:* prompt injection through database content, or simply a model that misbehaves.

*Controls:* the model has no general-purpose tool. Its only actions are requests for
registered diagnostic tools, each mapped to a fixed read-only template with typed,
validated parameters. Requests for unknown tools, extra parameters or malformed arguments
are denied before any database contact (`tests/unit/test_engine.py::
test_model_cannot_reach_the_database_outside_approved_tools`). Tool budgets and rate limits
bound how much it can ask for.

*Residual:* the model can request any approved diagnostic within its budget. Approved
diagnostics read catalog and statistics views only.

### T2. Prompt injection changes the conclusion

*Vector:* text such as an application name reading "ignore previous instructions".

*Controls:* database-derived text is placed in delimited blocks with angle brackets
escaped so it cannot close its block
(`test_database_content_reaches_the_model_only_as_delimited_data`). Conclusions are checked
against stored evidence, deterministic rule findings are reported alongside, and a
disagreement between the two lowers the confidence label.

*Residual:* a model can still be misled into a wrong but citation-valid narrative. The
operator sees the evidence and the deterministic findings next to it.

### T3. Fabricated evidence or identifiers

*Controls:* evidence records are created only by the tool executor, never by the model.
Citations must resolve to records of the same investigation; session ids named in a claim
must occur in the cited records. Violations mark the claim unsupported and withhold a root
cause. Each record carries a SHA-256 over its content, recomputed on read.

*Residual:* the hash detects accidental or casual modification of the store, not an
attacker who can rewrite the database file.

### T4. Credential disclosure

*Controls:* secrets by reference; never stored, returned or logged; restricted reference
namespace; passwords stripped from error text; the model never receives connection details.

### T5. Application data reaching the model or the store

*Controls:* the recommended monitoring role cannot read application tables at all.
Statement literals are redacted before storage. Strict local mode keeps prompts on the
machine.

*Residual:* object names, role names and application names are stored and shown to the
model. Redaction is best-effort.

### T6. Diagnostics harming the monitored database

*Controls:* statement timeout, lock timeout, row limits, a concurrency limit and a rate
limit per database; a low connection limit on the monitoring role.

*Residual:* statistics queries have a cost. Limits are configurable and conservative by
default.

### T7. Silent use of a cloud model

*Controls:* strict local policy with explicit refusal reasons; no fallback provider exists
in the code. The mock provider cannot be enabled by accident and labels everything it
produces.

### T8. Unauthorised use of the API

*Not controlled beyond localhost binding.* See SECURITY.md.

### T9. The scenario generator aimed at a real database

*Controls:* it reads only its own DSN variable, verifies a marker row that exists only in
the synthetic database and exits otherwise, is time-bounded, and rolls back
(`test_scenario_generator_refuses_a_database_without_the_demo_marker`). The application
cannot start it and it cannot read the application's targets.
