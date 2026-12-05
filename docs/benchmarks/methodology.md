# Benchmark methodology

**No benchmark results are published yet.** This page describes what LemonDBA measures
today and the rules for publishing numbers later.

## What is recorded today

Every investigation writes one row to `benchmark_runs` (see `GET /api/v1/benchmarks/runs`
and the Model Benchmarking page). The fields are computed from what actually happened:

| Metric | Source |
| --- | --- |
| `duration_seconds` | Wall clock for the investigation |
| `llm_calls`, `llm_latency_ms_total` | Measured by the client around each request |
| `prompt_tokens`, `completion_tokens` | Reported by the inference server. If the server reports no usage, an estimate is used for budgeting and `token_counts_estimated` is `true` |
| `time_to_first_token_ms_mean` | Measured from request start to the first streamed chunk |
| `tokens_per_second_mean` | From the server's own timings when it provides them, otherwise completion tokens divided by generation time; the source is recorded in `tokens_per_second_sources`. `null` when it cannot be derived |
| `tool_probe_latency_ms`, `tool_probe_was_cold_start` | The tool-calling check; includes model load time when the model was not already loaded |
| `tool_calls_requested / succeeded / failed / denied / malformed`, `tool_call_success_rate` | Counted by the engine |
| `structured_output` | `valid`, `repaired` or `invalid` for each structured step |
| `citations_total`, `citations_valid`, `citation_validity_rate` | From the deterministic verifier |
| `material_claims`, `unsupported_claims`, `unsupported_claim_rate` | From the verifier |
| `deterministic_rule_findings`, `evidence_records` | Counted |

The `environment` column records the model id, recipe, checkpoint, context window and its
source, the local-execution verdict, the server version and whatever hardware description
the inference server reported. Hardware values that the server does not report are stored
as `null` and displayed as unavailable. LemonDBA does not probe hardware itself and does
not display utilisation, temperature or power figures it has not been given.

Runs made with the mock provider are stored with `is_mock = true` and must be excluded
from any comparison of models.

## Not yet implemented

- A benchmark suite that runs fixed scenarios with known ground truth.
- Accuracy scoring (did the investigation identify the planted cause?).
- Deterministic-baseline versus AI-assisted comparison.
- Export to JSON, CSV and Markdown.

## Rules for publishing results

1. Only measured values. Nothing estimated, extrapolated or copied from elsewhere.
2. Each result states the hardware, operating system, Lemonade version, model id and
   checkpoint, backend, context window, LemonDBA commit and scenario.
3. Cold-start and warm runs are reported separately.
4. Report the number of runs and the spread, not a single best run.
5. A metric that could not be measured is reported as unavailable.
6. Results from the mock provider are never published as model results.
