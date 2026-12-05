# LemonDBA web console

The browser front end for LemonDBA: Command Center, Database Fleet, Investigations (with the
live Investigation Workspace), Model Benchmarking and AI Runtime.

React 19, TypeScript, Vite, Tailwind CSS 4, TanStack Query, react-router and lucide-react.
There is no charting library and no component kit; the small set of accessible primitives
lives in `src/components/ui`.

## Requirements

- Node.js 22.12 or newer (developed on Node 24, npm 11)
- The LemonDBA API for anything beyond the static shell. The app calls the relative base
  `/api/v1`.

## Commands

Run these from `apps/web`.

| Command | What it does |
| --- | --- |
| `npm install` | Install dependencies (`npm ci` for a clean, lockfile-exact install) |
| `npm run dev` | Vite dev server on http://localhost:5173, proxying `/api` to the API |
| `npm run build` | Type-check, then build the production bundle into `dist/` |
| `npm run preview` | Serve the built bundle locally, with the same `/api` proxy as `dev` |
| `npm run lint` | ESLint (typescript-eslint, strict type-checked rules) |
| `npm run typecheck` | `tsc -b --noEmit` |
| `npm test` | Vitest, single run |
| `npm run test:watch` | Vitest in watch mode |

### API location in development

`npm run dev` proxies `/api` to `http://127.0.0.1:8400`. To point at an API somewhere else,
set `LEMONDBA_API_URL` before starting the dev server:

```sh
# PowerShell
$env:LEMONDBA_API_URL = "http://127.0.0.1:9000"; npm run dev

# bash
LEMONDBA_API_URL=http://127.0.0.1:9000 npm run dev
```

## Docker

```sh
docker build -t lemondba-web apps/web
docker run --rm -p 8080:8080 lemondba-web
```

The image is a multi-stage build: Node builds the bundle, `nginx:alpine` serves it on port
8080. `nginx.conf` falls back to `index.html` for client-side routes and proxies `/api/` to
`http://api:8400`, so the container expects a service named `api` on the same Docker
network (as in the Compose setup). The proxy is configured for the investigation event
stream: HTTP/1.1 upstream, buffering off, one hour read timeout. `GET /healthz` answers
`ok` for health checks.

## Layout

```
src/
  api/          types.ts (mirrors the OpenAPI schemas), client.ts, queries.ts
  components/   shared components; ui/ holds the primitives (Button, Badge, Panel, Table,
                Tabs, Dialog/Drawer, Field, Notice, CodeBlock, KeyValue)
  hooks/        theme, live timeline (SSE with polling fallback), evidence selection
  lib/          pure helpers: formatting, status mapping, timeline event descriptions,
                JSON-schema form model, mock-inference banner logic
  pages/        one module per route; fleet/ and workspace/ have their own folders
  test/         test setup, fixtures and the fetch stub
```

## Rules this code follows

- **No fabricated data.** Every number, status and label comes from an API response. A
  missing value is shown as "Not reported" or "n/a", never as zero or a guess.
- **Mock inference is unmissable.** When the runtime reports `is_mock`, or an investigation
  reports `inference_is_mock`, a banner says so on every affected view.
- **Recommendations are export-only.** SQL is shown read-only with a Copy button. The
  approve/reject control only records a decision; nothing is executed.
- **API strings are untrusted.** They are rendered as text. `dangerouslySetInnerHTML` is
  banned by an ESLint rule.

## API types

`src/api/types.ts` is written by hand to match `docs/api/openapi.json`. The test
`src/api/contract.test.ts` compares every schema's property names and required lists with
that file and fails when they drift. It is skipped when the OpenAPI file is not present
(for example in a build context that contains only `apps/web`).

## Tests

Component and unit tests run in jsdom with Testing Library. They cover the evidence viewer,
the mock-inference banner, status and confidence badge mapping, the timeline event
formatter, the JSON-schema parameter form, the API client's error handling, the dialog's
focus handling, the Investigation Workspace and the color contrast of the theme tokens.
End-to-end (Playwright) tests are deferred.
