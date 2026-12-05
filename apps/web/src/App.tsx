import { Route, Routes } from "react-router";
import { AppShell } from "./components/AppShell";
import { BenchmarksPage } from "./pages/BenchmarksPage";
import { CommandCenterPage } from "./pages/CommandCenterPage";
import { FleetPage } from "./pages/fleet/FleetPage";
import { InvestigationsPage } from "./pages/InvestigationsPage";
import { NotFoundPage } from "./pages/NotFoundPage";
import { RuntimePage } from "./pages/RuntimePage";
import { WorkspacePage } from "./pages/workspace/WorkspacePage";

export function App() {
  return (
    <Routes>
      <Route element={<AppShell />}>
        <Route index element={<CommandCenterPage />} />
        <Route path="fleet" element={<FleetPage />} />
        <Route path="investigations" element={<InvestigationsPage />} />
        <Route path="investigations/:investigationId" element={<WorkspacePage />} />
        <Route path="benchmarks" element={<BenchmarksPage />} />
        <Route path="runtime" element={<RuntimePage />} />
        <Route path="*" element={<NotFoundPage />} />
      </Route>
    </Routes>
  );
}
