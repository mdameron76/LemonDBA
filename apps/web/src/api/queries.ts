import { queryOptions, useQuery } from "@tanstack/react-query";
import { api } from "./client";
import { isActiveStatus } from "../lib/status";

/** Query keys in one place so mutations invalidate exactly what they changed. */
export const keys = {
  overview: ["overview"] as const,
  runtime: ["runtime"] as const,
  models: ["models"] as const,
  engines: ["engines"] as const,
  tools: ["tools"] as const,
  targets: ["targets"] as const,
  investigations: ["investigations"] as const,
  investigation: (id: string) => ["investigations", id] as const,
  benchmarkRuns: ["benchmarks", "runs"] as const,
};

export const overviewQuery = queryOptions({
  queryKey: keys.overview,
  queryFn: ({ signal }) => api.overview(signal),
  refetchInterval: 10_000,
});

export const runtimeQuery = queryOptions({
  queryKey: keys.runtime,
  queryFn: ({ signal }) => api.runtime(signal),
  refetchInterval: 15_000,
});

export const modelsQuery = queryOptions({
  queryKey: keys.models,
  queryFn: ({ signal }) => api.models(signal),
});

export const enginesQuery = queryOptions({
  queryKey: keys.engines,
  queryFn: ({ signal }) => api.engines(signal),
  staleTime: 5 * 60_000,
});

export const toolsQuery = queryOptions({
  queryKey: keys.tools,
  queryFn: ({ signal }) => api.tools(signal),
  staleTime: 5 * 60_000,
});

export const targetsQuery = queryOptions({
  queryKey: keys.targets,
  queryFn: ({ signal }) => api.targets(signal),
});

export const benchmarkRunsQuery = queryOptions({
  queryKey: keys.benchmarkRuns,
  queryFn: ({ signal }) => api.benchmarkRuns(signal),
});

export function useRuntime() {
  return useQuery(runtimeQuery);
}

/** Investigations list; polls every 5 s while any investigation is still running. */
export function useInvestigations() {
  return useQuery({
    queryKey: keys.investigations,
    queryFn: ({ signal }) => api.investigations(signal),
    refetchInterval: (query) =>
      query.state.data?.some((item) => isActiveStatus(item.status)) ? 5_000 : false,
  });
}

/** One investigation; polls every 3 s while it is created or running. */
export function useInvestigation(id: string) {
  return useQuery({
    queryKey: keys.investigation(id),
    queryFn: ({ signal }) => api.investigation(id, signal),
    refetchInterval: (query) =>
      query.state.data && isActiveStatus(query.state.data.status) ? 3_000 : false,
  });
}
