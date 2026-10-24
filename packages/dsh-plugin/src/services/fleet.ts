import type { Context } from "@deepseek-ai/cordis";
import type { WorkspaceRealm } from "../workspace-route.js";
import { FLEET_SCHEMA_VERSION, type FleetOverview } from "./fleet-contract.js";

export interface FleetBuildOptions {
  readonly refresh?: boolean;
}

/** Placeholder until the fleet scanner lands; the route and UI contract stay stable. */
export async function buildFleetOverview(
  context: Context,
  realm: WorkspaceRealm,
  options: FleetBuildOptions = {}
): Promise<FleetOverview> {
  void context;
  void realm;
  void options;
  await Promise.resolve();
  return {
    schemaVersion: FLEET_SCHEMA_VERSION,
    generatedAt: new Date().toISOString(),
    stale: false,
    supported: false,
    reason: "尚未接入宿主工作区注册表。",
    workspaces: [],
    totals: {
      workspaces: 0,
      books: 0,
      chapters: 0,
      pausedRuns: 0,
      pendingCandidates: 0,
      issues: 0
    },
    skipped: [],
    nextRefreshAt: null
  };
}
