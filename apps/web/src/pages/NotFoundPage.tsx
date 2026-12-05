import { Link } from "react-router";
import { PageHeader } from "../components/PageHeader";
import { buttonClass } from "../components/ui/buttonClass";
import { EmptyState } from "../components/ui/Notice";

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page not found" />
      <div className="p-4">
        <EmptyState
          title="There is nothing at this address."
          action={
            <Link to="/" className={buttonClass("secondary")}>
              Go to Command Center
            </Link>
          }
        >
          The link may be out of date, or the module may be planned but not built yet.
        </EmptyState>
      </div>
    </>
  );
}
