import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import {
  COCODE_PROJECT_FILE_NAME,
  type CoCodeProjectFile,
  type CoCodeProjectFileScript,
} from "@cocode/contracts/cocodeProjectFile";
import { parseCoCodeProjectFile } from "@cocode/shared/cocodeProjectFile";

import { useProjectFileQuery } from "~/components/files/projectFilesQueryState";

const NO_SCRIPTS: ReadonlyArray<CoCodeProjectFileScript> = [];

export interface CoCodeProjectFileState {
  status: "loading" | "missing" | "invalid" | "valid";
  file: CoCodeProjectFile | null;
  scripts: ReadonlyArray<CoCodeProjectFileScript>;
  refresh: () => void;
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
  const refresh = query.refresh;
  if (contents === null) {
    return {
      status: isPending ? "loading" : "missing",
      file: null,
      scripts: NO_SCRIPTS,
      refresh,
    } as const;
  }
  const file = parseCoCodeProjectFile(contents);
  if (file === null) {
    return { status: "invalid", file: null, scripts: NO_SCRIPTS, refresh } as const;
  }
  return { status: "valid", file, scripts: file.scripts ?? NO_SCRIPTS, refresh } as const;
}
