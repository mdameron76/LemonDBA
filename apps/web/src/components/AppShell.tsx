import {
  Activity,
  Bot,
  Cpu,
  Database,
  Gauge,
  LayoutDashboard,
  Microscope,
  Moon,
  Share2,
  ShieldCheck,
  Sun,
  type LucideIcon,
} from "lucide-react";
import { NavLink, Outlet } from "react-router";
import { errorMessage } from "../api/client";
import { useRuntime } from "../api/queries";
import { useTheme } from "../hooks/useTheme";
import { cx } from "../lib/cx";
import { mockBanner } from "../lib/mock";
import { summarizeRuntime } from "../lib/runtime";
import { Badge, MockTag, StatusDot } from "./ui/Badge";
import { Logo } from "./Logo";
import { MockBanner } from "./MockBanner";

interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
}

const NAV: NavItem[] = [
  { to: "/", label: "Command Center", icon: LayoutDashboard, end: true },
  { to: "/fleet", label: "Database Fleet", icon: Database },
  { to: "/investigations", label: "Investigations", icon: Microscope },
  { to: "/benchmarks", label: "Model Benchmarking", icon: Gauge },
  { to: "/runtime", label: "AI Runtime", icon: Cpu },
];

const PLANNED: { label: string; icon: LucideIcon }[] = [
  { label: "Query Performance", icon: Activity },
  { label: "Reliability", icon: Activity },
  { label: "Security", icon: ShieldCheck },
  { label: "Knowledge Graph", icon: Share2 },
  { label: "AI Agents", icon: Bot },
];

function RuntimeIndicator() {
  const runtime = useRuntime();

  if (runtime.isPending) {
    return <p className="text-xs text-muted">Checking AI runtime</p>;
  }
  if (runtime.isError) {
    return (
      <div className="text-xs">
        <p className="flex items-center gap-1.5 font-medium text-fg">
          <StatusDot tone="crit" label="Status unavailable" />
          AI runtime status unavailable
        </p>
        <p className="mt-0.5 wrap-anywhere text-muted">{errorMessage(runtime.error)}</p>
      </div>
    );
  }

  const summary = summarizeRuntime(runtime.data);
  return (
    <div className="text-xs">
      <p className="flex flex-wrap items-center gap-1.5 font-medium text-fg">
        <StatusDot tone={summary.tone} label={summary.state} />
        <span>
          <span className="capitalize">{runtime.data.provider}</span>: {summary.state}
        </span>
        {runtime.data.is_mock ? <MockTag /> : null}
      </p>
      <p className="mt-0.5 wrap-anywhere text-muted">
        {runtime.data.active_model ? (
          <>
            Active model <span className="font-mono text-fg">{summary.detail}</span>
          </>
        ) : (
          summary.detail
        )}
      </p>
    </div>
  );
}

export function AppShell() {
  const { theme, toggle } = useTheme();
  const runtime = useRuntime();
  const banner = mockBanner("runtime", runtime.data?.is_mock);

  return (
    <div className="flex min-h-screen flex-col bg-app text-fg md:flex-row">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-accent focus:px-3 focus:py-1.5 focus:text-on-accent"
      >
        Skip to content
      </a>

      <aside className="flex shrink-0 flex-col border-b border-line bg-panel md:sticky md:top-0 md:h-screen md:w-56 md:border-r md:border-b-0">
        <div className="flex h-12 items-center border-b border-line px-3">
          <NavLink to="/" aria-label="LemonDBA, Command Center" className="rounded-md">
            <Logo />
          </NavLink>
        </div>

        <nav aria-label="Primary" className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
          <ul className="flex gap-0.5 overflow-x-auto md:flex-col md:overflow-visible">
            {NAV.map(({ to, label, icon: Icon, end }) => (
              <li key={to} className="shrink-0">
                <NavLink
                  to={to}
                  end={end ?? false}
                  className={({ isActive }) =>
                    cx(
                      "flex h-8 items-center gap-2 rounded-md border-l-2 px-2 text-[13px] whitespace-nowrap",
                      isActive
                        ? "border-accent-fg bg-raised font-medium text-fg"
                        : "border-transparent text-muted hover:bg-hover hover:text-fg",
                    )
                  }
                >
                  <Icon aria-hidden="true" size={15} className="shrink-0" />
                  {label}
                </NavLink>
              </li>
            ))}
          </ul>

          <div className="mt-4 hidden md:block">
            <h2 className="px-2 pb-1 text-[11px] font-semibold tracking-wide text-faint uppercase">
              Planned
            </h2>
            <ul aria-label="Planned modules, not available yet" className="flex flex-col gap-0.5">
              {PLANNED.map(({ label, icon: Icon }) => (
                <li
                  key={label}
                  className="flex h-8 cursor-not-allowed items-center gap-2 rounded-md border-l-2 border-transparent px-2 text-[13px] text-faint"
                >
                  <Icon aria-hidden="true" size={15} className="shrink-0" />
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                  <Badge>Planned</Badge>
                </li>
              ))}
            </ul>
          </div>
        </nav>

        <div className="hidden border-t border-line px-3 py-2.5 md:block">
          <h2 className="sr-only">AI runtime status</h2>
          <RuntimeIndicator />
        </div>
        <div className="flex items-center justify-between gap-2 border-t border-line px-3 py-2">
          <span className="text-[11px] text-faint">Local-first. Read-only diagnostics.</span>
          <button
            type="button"
            onClick={toggle}
            aria-label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            title={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg"
          >
            {theme === "dark" ? <Sun aria-hidden="true" size={14} /> : <Moon aria-hidden="true" size={14} />}
          </button>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        {banner ? <MockBanner banner={banner} /> : null}
        <main id="main" tabIndex={-1} className="flex min-w-0 flex-1 flex-col outline-none">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
