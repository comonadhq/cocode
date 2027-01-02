import {
  AuthEnvironmentMaintainScope,
  sessionGrantsScope,
  type AuthSessionState,
} from "@cocode/contracts/auth";
import { cliReleaseIndexPageUrl, newestCliReleaseVersion } from "@cocode/shared/cliRelease";
import { compareSemverVersions } from "@cocode/shared/semver";
import { getMessages, msg } from "gt-react-native";
import * as Schema from "effect/Schema";

export function canMaintainEnvironment(session: AuthSessionState | null, connected: boolean) {
  return (
    connected &&
    session?.authenticated === true &&
    sessionGrantsScope(session, AuthEnvironmentMaintainScope)
  );
}

const Release = Schema.Struct({
  tag_name: Schema.String,
  draft: Schema.optionalKey(Schema.Boolean),
});
const decodeReleases = Schema.decodeUnknownSync(Schema.Array(Release));

async function fetchReleases(url: string, accessToken: string, signal: AbortSignal) {
  const response = await fetch(url, {
    signal,
    headers: { Accept: "application/json", Authorization: `Bearer ${accessToken}` },
  });
  if (!response.ok) {
    throw new Error(
      (await getMessages())(
        msg`Could not check releases (${{ status: response.status }}). Try again.`,
      ),
    );
  }
  return response;
}

/** The release feed serves signed-in allowed users only, so callers pass the CoCode sign-in token. */
export async function findEnvironmentUpdate(
  currentVersion: string,
  signal: AbortSignal,
  getAccessToken: () => Promise<string | null>,
) {
  const accessToken = await getAccessToken();
  if (!accessToken)
    throw new Error((await getMessages())(msg("Sign in to CoCode to check for updates.")));
  let version: string | undefined;
  for (let page = 1; version === undefined; page++) {
    const response = await fetchReleases(cliReleaseIndexPageUrl(page), accessToken, signal);
    const releases = decodeReleases(await response.json());
    version = newestCliReleaseVersion(releases, "stable");
    if (releases.length < 100) break;
  }

  if (version === undefined)
    throw new Error((await getMessages())(msg("No stable release was found.")));
  return compareSemverVersions(version, currentVersion) > 0 ? version : null;
}
