import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { evidence } from "../test/fixtures";
import { EvidenceViewer } from "./EvidenceViewer";

describe("EvidenceViewer", () => {
  it("renders one table row per evidence row with columns taken from the row keys", () => {
    render(<EvidenceViewer evidence={evidence()} />);

    const table = screen.getByRole("table", { name: /rows returned by get_blocking_chains/i });
    const headers = within(table).getAllByRole("columnheader").map((th) => th.textContent);
    expect(headers).toEqual([
      "blocked_pid",
      "blocking_pid",
      "blocked_wait_seconds",
      "blocking_state",
      "blocked_query",
      "blocking_application",
      "blocked_by_pids",
    ]);
    // Header row plus the two data rows.
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(within(table).getByText("4242")).toBeInTheDocument();
    expect(within(table).getByText("93.4")).toBeInTheDocument();
  });

  it("stringifies arrays, marks SQL NULL, and leaves a missing key empty rather than inventing a value", () => {
    render(<EvidenceViewer evidence={evidence()} />);
    const table = screen.getByRole("table");
    const [, first, second] = within(table).getAllByRole("row");

    expect(within(first!).getByText("[4100]")).toBeInTheDocument();
    expect(within(first!).getByText("null")).toBeInTheDocument();
    // The second row has no blocking_application or blocked_by_pids key at all.
    const cells = within(second!).getAllByRole("cell");
    expect(cells[5]).toHaveTextContent(/^no value$/);
    expect(cells[6]).toHaveTextContent(/^no value$/);
    expect(within(second!).queryByText("0")).not.toBeInTheDocument();
  });

  it("renders untrusted strings as text, never as markup", () => {
    const { container } = render(<EvidenceViewer evidence={evidence()} />);
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(container.querySelector("img")).toBeNull();
  });

  it("shows the metadata of the record", () => {
    render(<EvidenceViewer evidence={evidence()} />);
    expect(screen.getByText("pg.blocking_chains.v1")).toBeInTheDocument();
    expect(screen.getByText("2026-03-01 10:15:30 UTC")).toBeInTheDocument();
    expect(screen.getByText("limit=25")).toBeInTheDocument();
    expect(screen.getByText("12.5 ms")).toBeInTheDocument();
    expect(screen.getByText("Query text is truncated to 500 characters.")).toBeInTheDocument();
    expect(screen.getByText(/^9f2c7a1d4b6e8f00/)).toBeInTheDocument();
    // Provenance key/values.
    expect(screen.getByText("Redacted values")).toBeInTheDocument();
    expect(screen.getByText("postgres")).toBeInTheDocument();
  });

  it("reports a verified integrity check", () => {
    render(<EvidenceViewer evidence={evidence({ integrity_ok: true })} />);
    expect(screen.getByText("Integrity verified")).toBeInTheDocument();
    expect(screen.queryByText(/integrity check failed/i)).not.toBeInTheDocument();
  });

  it("flags a failed integrity check prominently", () => {
    render(<EvidenceViewer evidence={evidence({ integrity_ok: false })} />);
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Integrity check failed");
    expect(alert).toHaveTextContent(/no longer matches its content hash/i);
    expect(screen.queryByText("Integrity verified")).not.toBeInTheDocument();
    expect(screen.getByText(/FAILED: stored content does not match the hash/)).toBeInTheDocument();
  });

  it("shows the error state when the diagnostic could not be collected", () => {
    render(
      <EvidenceViewer
        evidence={evidence({
          data: [],
          row_count: 0,
          error: { type: "permission_denied", message: "permission denied for view pg_stat_statements" },
        })}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("This diagnostic could not be collected");
    expect(alert).toHaveTextContent("permission_denied: permission denied for view pg_stat_statements");
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(screen.getByText("No rows: the diagnostic did not complete.")).toBeInTheDocument();
  });

  it("says so when a diagnostic succeeded with no rows", () => {
    render(<EvidenceViewer evidence={evidence({ data: [], row_count: 0 })} />);
    expect(screen.getByText("The diagnostic returned no rows.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("flags truncated results and shows how many rows are stored", () => {
    render(<EvidenceViewer evidence={evidence({ truncated: true, row_count: 40 })} />);
    expect(screen.getByTitle("The diagnostic returned more rows than were stored")).toHaveTextContent("Truncated");
    expect(screen.getByText("2 of 40 rows stored")).toBeInTheDocument();
  });

  it("toggles between the table and the raw JSON", async () => {
    const user = userEvent.setup();
    const record = evidence();
    render(<EvidenceViewer evidence={record} />);

    await user.click(screen.getByRole("button", { name: "Raw JSON" }));
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    const raw = screen.getByLabelText("Raw evidence rows (JSON)");
    expect(JSON.parse(raw.textContent)).toEqual(record.data);
    expect(screen.getByRole("button", { name: "Raw JSON" })).toHaveAttribute("aria-pressed", "true");

    await user.click(screen.getByRole("button", { name: "Table" }));
    expect(screen.getByRole("table")).toBeInTheDocument();
  });
});
