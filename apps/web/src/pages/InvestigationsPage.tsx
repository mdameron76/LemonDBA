import { Plus } from "lucide-react";
import { Link, useSearchParams } from "react-router";
import { useInvestigations } from "../api/queries";
import { NewInvestigationDialog } from "../components/NewInvestigationDialog";
import { PageHeader } from "../components/PageHeader";
import { Badge, MockTag, StatusBadge } from "../components/ui/Badge";
import { Button } from "../components/ui/Button";
import { EmptyState, ErrorNotice, Loading } from "../components/ui/Notice";
import { Panel } from "../components/ui/Panel";
import { Table, Td, Th, THead, Tr } from "../components/ui/Table";
import { NA, NOT_REPORTED, formatUtc, plural } from "../lib/format";
import { confidence, determination, investigationStatus, isActiveStatus } from "../lib/status";

export function InvestigationsPage() {
  const investigations = useInvestigations();
  const [searchParams, setSearchParams] = useSearchParams();
  const dialogOpen = searchParams.get("new") === "1";
  const initialTargetId = searchParams.get("target");

  function openDialog() {
    setSearchParams({ new: "1" });
  }

  function closeDialog() {
    setSearchParams({}, { replace: true });
  }

  const running = investigations.data?.filter((item) => isActiveStatus(item.status)).length ?? 0;

  return (
    <>
      <PageHeader
        title="Investigations"
        description="Evidence-backed investigations of a database problem. Each one records the diagnostics that were run, what the rules and the model concluded, and how those conclusions were verified."
        actions={
          <Button variant="primary" onClick={openDialog} icon={<Plus aria-hidden="true" size={13} />}>
            New investigation
          </Button>
        }
      />
      <div className="p-4">
        {investigations.isPending ? <Loading label="Loading investigations" /> : null}
        {investigations.isError ? (
          <ErrorNotice
            className="mb-3"
            title={
              investigations.data
                ? "The list could not be refreshed; showing the last response"
                : "Investigations could not be loaded"
            }
            error={investigations.error}
          />
        ) : null}
        {investigations.data ? (
          <Panel
            title="All investigations"
            meta={
              running > 0
                ? `${plural(investigations.data.length, "investigation")}, ${running} in progress, refreshing every 5 seconds`
                : `${plural(investigations.data.length, "investigation")}, newest first`
            }
            flush
          >
            {investigations.data.length === 0 ? (
              <div className="p-3">
                <EmptyState
                  title="No investigations yet"
                  action={
                    <Button variant="primary" onClick={openDialog}>
                      New investigation
                    </Button>
                  }
                >
                  Start one by choosing a database and describing the symptom. You need at least
                  one database target in Database Fleet.
                </EmptyState>
              </div>
            ) : (
              <Table caption="Investigations, newest first">
                <THead>
                  <tr>
                    <Th>Question</Th>
                    <Th>Target</Th>
                    <Th>Status</Th>
                    <Th>Determination</Th>
                    <Th title="Evidence sufficiency, not a probability">Evidence sufficiency</Th>
                    <Th>Model</Th>
                    <Th>Created (UTC)</Th>
                  </tr>
                </THead>
                <tbody>
                  {investigations.data.map((item) => (
                    <Tr key={item.id} className="hover:bg-hover/50">
                      <Td className="max-w-xl">
                        <Link
                          to={`/investigations/${encodeURIComponent(item.id)}`}
                          className="text-[13px] font-medium wrap-anywhere text-fg underline-offset-2 hover:underline"
                        >
                          {item.question}
                        </Link>
                        <div className="font-mono text-[11px] text-faint">{item.id}</div>
                        {item.error ? <div className="mt-0.5 wrap-anywhere text-crit">{item.error}</div> : null}
                      </Td>
                      <Td className="whitespace-nowrap">{item.target_name ?? NOT_REPORTED}</Td>
                      <Td>
                        <div className="flex flex-col items-start gap-1">
                          <StatusBadge status={investigationStatus(item.status)} />
                          {isActiveStatus(item.status) ? (
                            <span className="text-muted">Phase: {item.phase}</span>
                          ) : null}
                        </div>
                      </Td>
                      <Td>
                        <StatusBadge status={determination(item.determination)} dot={false} />
                      </Td>
                      <Td>
                        <StatusBadge status={confidence(item.confidence)} dot={false} />
                      </Td>
                      <Td>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono wrap-anywhere">{item.inference_model ?? NA}</span>
                          {item.inference_is_mock ? <MockTag /> : null}
                        </div>
                        {item.inference_provider ? (
                          <div className="text-muted">
                            <Badge>{item.inference_provider}</Badge>
                          </div>
                        ) : null}
                      </Td>
                      <Td className="whitespace-nowrap tabular-nums">{formatUtc(item.created_at)}</Td>
                    </Tr>
                  ))}
                </tbody>
              </Table>
            )}
          </Panel>
        ) : null}
      </div>
      <NewInvestigationDialog open={dialogOpen} onClose={closeDialog} initialTargetId={initialTargetId} />
    </>
  );
}
