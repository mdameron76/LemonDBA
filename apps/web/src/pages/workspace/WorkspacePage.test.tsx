import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InvestigationDetail } from "../../api/types";
import { MOCK_BANNER_TEXT } from "../../lib/mock";
import { evidence, investigation, timelineEvent } from "../../test/fixtures";
import { renderApp, stubApi } from "../../test/render";
import { RECOMMENDATION_DISCLAIMER } from "./RecommendationCard";
import { WorkspacePage } from "./WorkspacePage";

const BASE = "/api/v1/investigations/inq_test01";

const EVENTS = [
  timelineEvent(1, "status", { status: "running" }),
  timelineEvent(2, "phase", { phase: "triage" }),
  timelineEvent(3, "tool_completed", { tool: "get_blocking_chains", evidence_id: "ev_blocking01", row_count: 2, duration_ms: 12.5, error: null }),
  timelineEvent(4, "status", { status: "completed", error: null }),
];

// jsdom has no EventSource, so the workspace uses its polling fallback (GET /timeline).
function open(detail: InvestigationDetail, extra: Parameters<typeof stubApi>[0] = {}) {
  const requests = stubApi({
    [`GET ${BASE}`]: detail,
    [`GET ${BASE}/timeline`]: EVENTS,
    ...extra,
  });
  renderApp(
    <Routes>
      <Route path="/investigations/:investigationId" element={<WorkspacePage />} />
    </Routes>,
    { route: "/investigations/inq_test01" },
  );
  return requests;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Investigation workspace", () => {
  it("shows the header, the assessment and the timeline from the API", async () => {
    open(investigation());

    expect(await screen.findByRole("heading", { level: 1, name: /sessions appear to be stuck/i })).toBeInTheDocument();
    expect(screen.getByText("orders-primary")).toBeInTheDocument();
    expect(screen.getByText("Reliability engineer (AI role)")).toBeInTheDocument();
    expect(screen.getByText("1m 04s")).toBeInTheDocument();
    expect(screen.getByText("Session 4100 is idle in transaction and blocks two sessions.")).toBeInTheDocument();
    expect(screen.getByText("Root cause identified")).toBeInTheDocument();
    // Confidence is labelled as evidence sufficiency and explicitly not a probability.
    expect(screen.getByRole("heading", { name: "Evidence sufficiency" })).toBeInTheDocument();
    expect(screen.getByText(/this is not a probability/i)).toBeInTheDocument();
    expect(screen.getByText("every citation of the root cause resolves to stored evidence")).toBeInTheDocument();

    expect(await screen.findByText("get_blocking_chains completed")).toBeInTheDocument();
    expect(screen.getByText("Investigation completed")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /export report/i })).toHaveAttribute(
      "href",
      "/api/v1/investigations/inq_test01/report?format=markdown",
    );
    // Completed: nothing to cancel.
    expect(screen.queryByRole("button", { name: /cancel investigation/i })).not.toBeInTheDocument();
  });

  it("does not show the mock banner for a real-model investigation", async () => {
    open(investigation());
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByText(MOCK_BANNER_TEXT)).not.toBeInTheDocument();
  });

  it("shows the mock banner when the investigation used the test mock", async () => {
    open(investigation({ inference_is_mock: true, inference_provider: "mock" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(MOCK_BANNER_TEXT);
    expect(screen.getAllByText("MOCK").length).toBeGreaterThan(0);
  });

  it("splits findings by source and labels each one", async () => {
    open(investigation());
    await screen.findByRole("heading", { level: 1 });

    const rule = screen.getByText("Session 4100 is blocking 2 session(s)").closest("li")!;
    expect(within(rule).getByText("Deterministic rule")).toBeInTheDocument();
    expect(within(rule).getByText("High")).toBeInTheDocument();
    expect(within(rule).getByText("pg.blocking_chain")).toBeInTheDocument();

    const ai = screen.getByText("Connection usage is low").closest("li")!;
    expect(within(ai).getByText("AI")).toBeInTheDocument();
    expect(within(ai).getByText("Unsupported")).toBeInTheDocument();
    expect(within(ai).getByText(/cites evidence that does not exist/)).toBeInTheDocument();
    // A citation that matches no stored record is flagged, not linked.
    expect(within(ai).getByText("ev_missing99").parentElement).toHaveTextContent("not found");
    expect(within(ai).queryByRole("button", { name: "Show evidence ev_missing99" })).not.toBeInTheDocument();
  });

  it("selects an evidence record from any evidence-id chip and moves focus to the inspector", async () => {
    const user = userEvent.setup();
    open(investigation());
    await screen.findByRole("heading", { level: 1 });

    const inspector = screen.getByRole("region", { name: "Evidence inspector" });
    // The first record is shown until the user picks one.
    expect(within(inspector).getByRole("article", { name: "Evidence ev_health01" })).toBeInTheDocument();

    const rule = screen.getByText("Session 4100 is blocking 2 session(s)").closest("li")!;
    await user.click(within(rule).getByRole("button", { name: "Show evidence ev_blocking01" }));

    const record = within(inspector).getByRole("article", { name: "Evidence ev_blocking01" });
    expect(within(record).getByText("pg.blocking_chains.v1")).toBeInTheDocument();
    expect(within(record).getByRole("table")).toBeInTheDocument();
    expect(inspector).toHaveFocus();
  });

  it("highlights the evidence a finding cites when the finding is selected", async () => {
    const user = userEvent.setup();
    open(investigation());
    await screen.findByRole("heading", { level: 1 });

    const inspector = screen.getByRole("region", { name: "Evidence inspector" });
    const list = within(inspector).getByRole("list", { name: "Evidence records" });
    expect(within(list).queryByText("Cited")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Highlight evidence cited by Session 4100 is blocking 2 session(s)" }));

    const rows = within(list).getAllByRole("listitem");
    const health = rows.find((row) => row.textContent.includes("ev_health01"))!;
    const blocking = rows.find((row) => row.textContent.includes("ev_blocking01"))!;
    expect(within(blocking).getByText("Cited")).toBeInTheDocument();
    expect(within(health).queryByText("Cited")).not.toBeInTheDocument();
    // The cited record is also opened, side by side with the finding.
    expect(within(inspector).getByRole("article", { name: "Evidence ev_blocking01" })).toBeInTheDocument();
  });

  it("explains a deterministic-only result with the API's inference note", async () => {
    open(
      investigation({
        determination: "deterministic_only",
        confidence: null,
        inference_model: null,
        inference_note: "AI analysis was skipped: the inference server is not reachable",
        root_cause: null,
        metrics: null,
        environment: null,
      }),
    );
    expect(await screen.findByText("AI analysis was skipped. Deterministic findings are shown.")).toBeInTheDocument();
    expect(screen.getByText("AI analysis was skipped: the inference server is not reachable")).toBeInTheDocument();
    expect(screen.getByText("None used")).toBeInTheDocument();
    expect(screen.getByText("No root cause was reported for this investigation.")).toBeInTheDocument();
  });

  it("explains a failed analysis with the API's inference note", async () => {
    open(investigation({ determination: "analysis_failed", confidence: null, inference_note: "AI analysis failed: HTTP 500", root_cause: null }));
    expect(await screen.findByText("AI analysis failed. Deterministic findings are shown.")).toBeInTheDocument();
    expect(screen.getByText("AI analysis failed: HTTP 500")).toBeInTheDocument();
  });

  it("withholds an unsupported root cause instead of presenting it", async () => {
    open(
      investigation({
        determination: "insufficient_evidence",
        root_cause: {
          statement: "Session 9999 is holding an exclusive lock.",
          evidence_ids: ["ev_blocking01"],
          verification_status: "unsupported",
          verification_notes: ["names session id(s) that do not appear in the cited evidence: 9999"],
          withheld: true,
        },
      }),
    );
    expect(await screen.findByText("Proposed root cause withheld: not supported by cited evidence")).toBeInTheDocument();
    expect(screen.getByText(/names session id\(s\) that do not appear/)).toBeInTheDocument();
    expect(screen.getByText("Session 9999 is holding an exclusive lock.").className).toContain("line-through");
    expect(screen.queryByRole("heading", { name: "Root cause" })).not.toBeInTheDocument();
  });

  it("shows hardware as not reported when the inference server did not report it", async () => {
    const user = userEvent.setup();
    open(investigation());
    await screen.findByRole("heading", { level: 1 });
    await user.click(screen.getByRole("tab", { name: "Limits, usage and metrics" }));

    expect(screen.getByText("Not reported by the inference server")).toBeInTheDocument();
    // A null metric is n/a, never zero.
    const row = screen.getByText("Tokens per second mean").closest("div")!;
    expect(row).toHaveTextContent("n/a");
  });

  it("presents recommendations as export-only proposals with read-only SQL", async () => {
    const user = userEvent.setup();
    open(investigation());
    await screen.findByRole("heading", { level: 1 });
    await user.click(screen.getByRole("tab", { name: /recommendations/i }));

    const card = screen.getByRole("article", { name: /set idle_in_transaction_session_timeout/i });
    expect(within(card).getByText(RECOMMENDATION_DISCLAIMER)).toBeInTheDocument();
    expect(RECOMMENDATION_DISCLAIMER).toBe("Proposal for human review. LemonDBA does not execute changes.");

    const sql = within(card).getByLabelText(/proposed sql/i);
    expect(sql.tagName).toBe("PRE");
    expect(sql).toHaveTextContent("ALTER ROLE app SET idle_in_transaction_session_timeout = '60s';");
    expect(within(card).queryByRole("textbox", { name: /sql/i })).not.toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "Copy" })).toBeInTheDocument();
    expect(within(card).getByText(/only records your decision/i)).toBeInTheDocument();
    expect(within(card).getByText("No decision has been recorded.")).toBeInTheDocument();
    // There is no control that would run anything.
    expect(within(card).queryByRole("button", { name: /execute|apply|run/i })).not.toBeInTheDocument();
  });

  it("records a decision through the approvals endpoint, and only that", async () => {
    const user = userEvent.setup();
    const requests = open(investigation(), {
      "POST /api/v1/recommendations/rec_1/approvals": (request) => ({
        status: 201,
        body: { id: "apr_1", recommendation_id: "rec_1", created_at: "2026-03-01T11:00:00+00:00", ...(request.body as object) },
      }),
    });
    await screen.findByRole("heading", { level: 1 });
    await user.click(screen.getByRole("tab", { name: /recommendations/i }));
    const card = screen.getByRole("article", { name: /set idle_in_transaction_session_timeout/i });

    // A name is required so the decision can be attributed.
    await user.click(within(card).getByRole("button", { name: "Record approval" }));
    expect(within(card).getByRole("alert")).toHaveTextContent(/enter your name/i);
    expect(requests.some((r) => r.method === "POST")).toBe(false);

    await user.type(within(card).getByLabelText(/decided by/i), "dana");
    await user.type(within(card).getByLabelText("Note"), "Agreed with app team");
    await user.click(within(card).getByRole("button", { name: "Record rejection" }));

    await waitFor(() => {
      expect(within(card).getByText("Decision recorded.")).toBeInTheDocument();
    });
    const posts = requests.filter((r) => r.method === "POST");
    expect(posts).toEqual([
      {
        method: "POST",
        path: "/api/v1/recommendations/rec_1/approvals",
        body: { decision: "rejected", decided_by: "dana", note: "Agreed with app team" },
      },
    ]);
  });

  it("offers Cancel only while the investigation is running, and posts to /cancel", async () => {
    const user = userEvent.setup();
    const running = investigation({
      status: "running",
      phase: "collecting",
      completed_at: null,
      determination: null,
      confidence: null,
      summary: null,
      root_cause: null,
      findings: [],
      recommendations: [],
      evidence: [evidence()],
    });
    const requests = open(running, {
      [`GET ${BASE}/timeline`]: EVENTS.slice(0, 3),
      [`POST ${BASE}/cancel`]: { ...running, status: "cancelled" },
    });

    await user.click(await screen.findByRole("button", { name: "Cancel investigation" }));
    await waitFor(() => {
      expect(requests.some((r) => r.method === "POST" && r.path === `${BASE}/cancel`)).toBe(true);
    });
    expect(screen.getByText("Investigation in progress")).toBeInTheDocument();
    expect(screen.getByText("In progress")).toBeInTheDocument();
    // The live timeline's phase is newer than the polled record's.
    expect(screen.getByTitle("Current phase of the investigation state machine")).toHaveTextContent("Phase: triage");
  });

  it("reports a missing investigation with the API's message", async () => {
    stubApi({});
    renderApp(
      <Routes>
        <Route path="/investigations/:investigationId" element={<WorkspacePage />} />
      </Routes>,
      { route: "/investigations/inq_nope" },
    );
    expect(await screen.findByText("Investigation not found")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to investigations" })).toBeInTheDocument();
  });
});
