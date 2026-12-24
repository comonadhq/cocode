import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import type { ProviderDriverKind } from "@cocode/contracts/providerInstance";
import { T, Var } from "gt-react";
import { InfoIcon } from "lucide-react";

import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { Alert, AlertDescription } from "../ui/alert";

const USER_DOCS_URL = "https://github.com/comonadhq/cocode/blob/main/docs/user";

const MULTIPLE_ACCOUNT_DOCS = new Map<string, { readonly name: string; readonly url: string }>([
  ["codex", { name: "Codex", url: `${USER_DOCS_URL}/providers-codex.md#use-multiple-accounts` }],
  [
    "claudeAgent",
    {
      name: "Claude",
      url: `${USER_DOCS_URL}/providers-claude.md#separate-accounts-or-configurations`,
    },
  ],
]);

/** Shown while adding a Claude or Codex account when the environment already has one signed in. */
export function MultipleAccountsNote({
  environmentId,
  driver,
}: {
  readonly environmentId: EnvironmentId;
  readonly driver: ProviderDriverKind;
}) {
  const docs = MULTIPLE_ACCOUNT_DOCS.get(driver);
  const hasSignedInAccount = useAtomValue(
    providersIgnoringCheckedAtAtom(environmentId),
    (providers) =>
      docs !== undefined &&
      providers.some(
        (provider) => provider.driver === driver && provider.auth.status === "authenticated",
      ),
  );
  if (!docs || !hasSignedInAccount) return null;
  return (
    <Alert variant="info" role="note">
      <InfoIcon aria-hidden />
      <AlertDescription>
        <p>
          <T>
            We do not recommend managing multiple <Var>{docs.name}</Var> accounts in CoCode.{" "}
            <a
              href={docs.url}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 hover:text-foreground"
            >
              More info
            </a>
          </T>
        </p>
      </AlertDescription>
    </Alert>
  );
}
