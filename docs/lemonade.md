# Using Lemonade with LemonDBA

LemonDBA uses [Lemonade](https://lemonade-server.ai) as its only inference backend. Lemonade
runs on the host, not in a container, so it has direct access to the machine's CPU, GPU and
NPU. LemonDBA talks to its OpenAI-compatible API.

> Verified on 2026-12-05 against **Lemonade Server 2026.50.5** on Windows 11 (Intel
> i7-1255U, integrated graphics, llama.cpp Vulkan backend) with
> `Qwen3-4B-Instruct-2507-GGUF`. Other versions, operating systems and hardware have not
> been tested; check with `lemonade --help` and the documentation for your version.

## Setup

1. Install Lemonade from <https://lemonade-server.ai> (on Windows,
   `winget install AMD.LemonadeServer` installs the same MSI). The server starts with the
   operating system and listens on loopback only.
2. Pull a model that supports tool calling. A small one is enough to start:

   ```bash
   lemonade pull Qwen3-4B-Instruct-2507-GGUF     # 2.4 GB; labelled tool-calling
   lemonade list --downloaded
   ```

   Pick a model that Lemonade labels `tool-calling`. `Qwen3-4B-GGUF` (the reasoning
   variant) does not carry that label.
3. Check the server: `lemonade status`. Its default address is `http://localhost:13305`.
4. Start LemonDBA (`docker compose up -d --build`). Open **AI Runtime** in the web console,
   or:

   ```bash
   curl http://127.0.0.1:8400/api/v1/runtime
   ```

   `active_model` names the model investigations will use. If it is null,
   `unavailable_reason` says exactly why.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `LEMONDBA_LEMONADE_BASE_URL` | `http://localhost:13305/v1` (in Compose: `http://host.docker.internal:13305/v1`) | Lemonade's OpenAI-compatible base URL |
| `LEMONDBA_LEMONADE_API_KEY` | empty | Only if Lemonade was started with `LEMONADE_API_KEY` |
| `LEMONDBA_MODEL_INVESTIGATION` | empty | Model id to use. Empty selects automatically |
| `LEMONDBA_STRICT_LOCAL` | `true` | Refuse models whose local execution cannot be verified |
| `LEMONDBA_LEMONADE_ALLOWED_HOSTS` | `["host.docker.internal"]` | Extra host names accepted as "this machine" |

Automatic selection prefers, in order: verified-local models, models already loaded, models
labelled for tool calling, then the smallest model of at least 1.5 GB. Before a model is
used, LemonDBA asks it to make one trivial tool call; a model that cannot do that is not
used.

## Context size

LemonDBA budgets its prompts to the context the model is **loaded with**, which Lemonade
reports as `context_length` once the model is loaded. It does not use
`max_context_window`, which is what the model could support. On the test machine Lemonade
loaded the model with a 4,096-token context by default. That works, but evidence is
truncated hard to fit. A larger context gives the model more of the evidence:

```bash
lemonade load Qwen3-4B-Instruct-2507-GGUF --ctx-size 16384
```

The AI Runtime page shows the context in use and where the figure came from
(`server_reported`, or `configured_fallback` if the server did not say).

## Slow hardware

An investigation makes four or five model calls. On the CPU-class test machine (about 5
tokens per second) one investigation took close to ten minutes, which is the default
limit. If investigations stop with a time-limit note, raise the limit:

```bash
LEMONDBA_INVESTIGATION_MAX_SECONDS=900 docker compose up -d api
```

These are observations from single runs on one machine, not benchmark results.

## Strict local mode

Lemonade can route requests to cloud providers. LemonDBA does not treat "the API is on
localhost" as proof that inference is local. In strict local mode (the default) a model is
used only if all of the following hold:

- the endpoint is loopback or an explicitly allowed host name;
- the model's recipe is a known local execution backend, not `cloud`;
- the model carries no cloud-provider, cost or routing fields;
- its id does not carry the prefix of a cloud provider configured in Lemonade;
- the server reports its weights as downloaded.

Anything that cannot be verified is refused, and the reason is shown in the UI and API. No
prompt is sent to a refused model. There is no fallback to another provider.

## Verifying that inference is offline

1. Load the model once while online (`lemonade pull`, then run one investigation).
2. Disconnect the machine from the network (disable Wi-Fi and unplug Ethernet).
3. Start Scenario A and run an investigation:

   ```bash
   ./scripts/demo.sh blocking-start
   ./scripts/demo.sh investigate
   ```

4. The investigation should complete with a model named in the report. If it does, the
   model ran locally: there was no network to reach anything else.

For a stronger check, watch outbound connections from the Lemonade process during a run
with your operating system's tools (Resource Monitor on Windows, `ss -tp` or `nethogs` on
Linux).

## Networking between containers and Lemonade

LemonDBA's API container reaches the host as `host.docker.internal`.

- **Docker Desktop (Windows, macOS):** `host.docker.internal` reaches services bound to the
  host's loopback interface, so Lemonade can keep its default localhost binding. *Verified
  on Windows 11 with Docker Desktop: the API container reached a Lemonade server listening
  only on `127.0.0.1` and `::1`. Not verified on macOS.*
- **Linux (Docker Engine):** `host.docker.internal` maps to the Docker bridge gateway
  (usually `172.17.0.1`), which is not loopback. A Lemonade server bound to `127.0.0.1` is
  not reachable from containers. Options, most contained first:
  1. Bind Lemonade to the bridge address only, for example
     `lemonade config set host=172.17.0.1`, and add a firewall rule limiting it to the
     Docker subnet.
  2. Run the API outside Docker
     (`uv run uvicorn lemondba.api.app:app_factory --factory --host 127.0.0.1 --port 8400`)
     so it uses loopback directly.

  Do not bind Lemonade to `0.0.0.0` on a machine reachable from other networks. *Not yet
  verified on Linux.*

## When Lemonade is not available

Nothing breaks. Health snapshots, diagnostics and rule findings keep working, and an
investigation completes with `determination: deterministic_only` and a note explaining that
AI analysis was skipped and why.

## Proving compatibility with your Lemonade build

```bash
cd apps/api
uv run pytest -m live_lemonade -rs
```

These tests use the real server and a real model: status and model discovery, local-model
resolution, a real tool call, and a full investigation against the demo database.
