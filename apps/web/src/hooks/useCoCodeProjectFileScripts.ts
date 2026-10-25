import {
  COCODE_PROJECT_FILE_NAME,
  type EnvironmentId,
  type CoCodeProjectFile,
  type CoCodeProjectFileScript,
} from "@cocode/contracts";
import { parseCoCodeProjectFile } from "@cocode/shared/cocodeProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<CoCodeProjectFileScript> = [];

export interface CoCodeProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: CoCodeProjectFile | null;
  scripts: ReadonlyArray<CoCodeProjectFileScript>;
}

export function useCoCodeProjectFileState(
  environmentId: EnvironmentId,
  cwd: string | null,
): CoCodeProjectFileState {
  const query = useProjectFileQuery(
    environmentId,
    cwd ?? "",
    COCODE_PROJECT_FILE_NAME,
    cwd !== null,
  );
  const contents = query.data && !query.data.truncated ? query.data.contents : null;
  const isPending = query.isPending;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
    } as const;
  }
  const file = parseCoCodeProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS } as const;
}

export function useCoCodeProjectFileScripts(
  environmentId: EnvironmentId,
  cwd: string | null,
): ReadonlyArray<CoCodeProjectFileScript> {
  return useCoCodeProjectFileState(environmentId, cwd).scripts;
}
