import { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as Schema from "effect/Schema";

const isEnvironmentId = Schema.is(EnvironmentId);

export interface WorkflowRunLink {
  readonly environmentId: EnvironmentId;
  readonly runId: string;
}

export function parseWorkflowRunHref(href: string): WorkflowRunLink | null {
  if (!href.startsWith("/workflows?")) return null;
  const query = href.slice("/workflows?".length).split("#", 1)[0] ?? "";
  const params = new URLSearchParams(query);
  const environmentId = params.get("env")?.trim();
  const runId = params.get("run")?.trim();
  if (!isEnvironmentId(environmentId) || !runId) return null;
  return { environmentId, runId };
}
