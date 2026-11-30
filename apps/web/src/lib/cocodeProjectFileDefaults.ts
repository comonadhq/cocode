import {
  COCODE_PROJECT_FILE_NAME,
  type EnvironmentId,
  type ProjectReadFileResult,
  type CoCodeProjectFile,
} from "@cocode/contracts";
import { parseCoCodeProjectFile } from "@cocode/shared/cocodeProjectFile";
import { executeAtomQuery } from "@cocode/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";

import {
  getProjectFileQueryAtom,
  resolveProjectFileQueryData,
} from "~/components/files/projectFilesQueryState";
import { appAtomRegistry } from "~/rpc/atomRegistry";

function toCoCodeProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  result: ProjectReadFileResult | null,
): CoCodeProjectFile | null {
  const data = resolveProjectFileQueryData(
    environmentId,
    workspaceRoot,
    COCODE_PROJECT_FILE_NAME,
    result,
  );
  if (data === null || data.exists === false || data.truncated) return null;
  return parseCoCodeProjectFile(data.contents);
}

export async function readCoCodeProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
  signal?: AbortSignal,
): Promise<CoCodeProjectFile | null> {
  const result = await executeAtomQuery(
    appAtomRegistry,
    getProjectFileQueryAtom(environmentId, workspaceRoot, COCODE_PROJECT_FILE_NAME),
    { reportDefect: false, reportFailure: false, signal },
  );
  return toCoCodeProjectFile(
    environmentId,
    workspaceRoot,
    result._tag === "Success" ? result.value : null,
  );
}

/** The project's cocode.json from an earlier read, or `undefined` when none has loaded yet. */
export function peekCoCodeProjectFile(
  environmentId: EnvironmentId,
  workspaceRoot: string,
): CoCodeProjectFile | null | undefined {
  const result = appAtomRegistry.get(
    getProjectFileQueryAtom(environmentId, workspaceRoot, COCODE_PROJECT_FILE_NAME),
  );
  return AsyncResult.isSuccess(result)
    ? toCoCodeProjectFile(environmentId, workspaceRoot, result.value)
    : undefined;
}
