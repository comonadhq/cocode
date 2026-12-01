import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { SharedContextPage, managedRelaySessionAtom } from "@cocode/client-runtime/relay";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { LibraryBigIcon } from "lucide-react";
import { useContext } from "react";

import { hasCloudPublicConfig } from "../cloud/publicConfig";
import { sharedContextAccount } from "../cloud/sharedContextState";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "./CommandPalette.logic";
import { requestSharedContextAction } from "./settings/sharedContext/sharedContextActionState";
import { requestSharedContextFocus } from "./settings/sharedContext/sharedContextFocus";

const NO_ITEMS: ReadonlyArray<CommandPaletteActionItem> = [];

function searchTermsForCommand(command: SharedContextPage.PaletteCommand): ReadonlyArray<string> {
  if (command.intent.kind === "open") {
    const view = SharedContextPage.PAGE_VIEWS[command.intent.view];
    return [command.label, "shared context", view.title, view.explainer];
  }
  return [command.label, "shared context", command.intent.label];
}

export function useCommandPaletteSharedContextItems(): ReadonlyArray<CommandPaletteActionItem> {
  const registry = useContext(RegistryContext);
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const activeSession = useAtomValue(managedRelaySessionAtom);
  // Mount overview-only accountAtom (never pageAtom) so opening the palette issues zero list queries.
  const account = useAtomValue(sharedContextAccount.accountAtom);

  if (!hasCloudPublicConfig() && activeSession === null && account.kind === "signed-out") {
    return NO_ITEMS;
  }

  const sessionKey = account.kind === "signed-out" ? null : account.sessionKey;
  return SharedContextPage.paletteCommands(account).map((command): CommandPaletteActionItem => {
    const intent = command.intent;
    if (intent.kind === "open") {
      const targetView = intent.view;
      const section = SharedContextPage.PAGE_VIEWS[targetView].sections[0]!;
      return {
        kind: "action",
        value: `action:${command.id}`,
        title: command.label,
        searchTerms: searchTermsForCommand(command),
        icon: <LibraryBigIcon className={ITEM_ICON_CLASS} />,
        run: async () => {
          requestSharedContextFocus({ view: targetView, section, sessionKey }, registry);
          await navigate({
            to: "/settings/shared-context",
            hash: "",
            replace: pathname === "/settings/shared-context",
            hashScrollIntoView: false,
          });
        },
      };
    }

    return {
      kind: "action",
      value: `action:${command.id}`,
      title: command.label,
      searchTerms: searchTermsForCommand(command),
      icon: <LibraryBigIcon className={ITEM_ICON_CLASS} />,
      run: async () => {
        if (account.kind !== "ready") return;
        requestSharedContextAction(
          {
            session: account.session,
            intent,
            rowKey: command.id,
          },
          registry,
        );
      },
    };
  });
}
