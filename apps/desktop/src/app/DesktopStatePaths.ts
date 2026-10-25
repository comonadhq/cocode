import * as Option from "effect/Option";

export type JoinPath = (first: string, ...segments: string[]) => string;

function normalizeConfiguredBaseDir(cocodeHome: Option.Option<string>): Option.Option<string> {
  if (Option.isNone(cocodeHome)) {
    return Option.none();
  }
  const trimmed = cocodeHome.value.trim();
  return trimmed.length > 0 ? Option.some(trimmed) : Option.none();
}

export function resolveDesktopBaseDir(input: {
  readonly homeDirectory: string;
  readonly joinPath: JoinPath;
  readonly cocodeHome: Option.Option<string>;
}): string {
  return Option.getOrElse(normalizeConfiguredBaseDir(input.cocodeHome), () =>
    input.joinPath(input.homeDirectory, ".cocode"),
  );
}

export function resolveDesktopStateDir(input: {
  readonly baseDir: string;
  readonly isDevelopment: boolean;
  readonly joinPath: JoinPath;
  readonly cocodeHome: Option.Option<string>;
}): string {
  const useDevSubdir =
    input.isDevelopment && Option.isNone(normalizeConfiguredBaseDir(input.cocodeHome));
  return input.joinPath(input.baseDir, useDevSubdir ? "dev" : "userdata");
}
