import { msg, T, useMessages } from "gt-react";
import { ServerIcon, SmartphoneIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useAuth } from "../../auth/AuthProvider";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { MobileClientsUserProfilePage } from "./MobileClientsUserProfilePage";
import { CoCodeConnectUserProfilePage } from "./CoCodeConnectUserProfilePage";

export const COCODE_CONNECT_ACCOUNT_PAGES = [
  {
    label: msg("Mobile clients"),
    url: "mobile-clients",
    icon: <SmartphoneIcon className="size-4" />,
    content: <MobileClientsUserProfilePage />,
  },
  {
    label: "CoCode Connect",
    url: "cocode-connect",
    icon: <ServerIcon className="size-4" />,
    content: <CoCodeConnectUserProfilePage />,
  },
] as const;

type CoCodeConnectAccountPageUrl = (typeof COCODE_CONNECT_ACCOUNT_PAGES)[number]["url"];

export function useCoCodeConnectAccountPage(): {
  readonly open: ((page?: CoCodeConnectAccountPageUrl) => void) | null;
  readonly portals: ReactNode;
} {
  const { isSignedIn } = useAuth();
  const m = useMessages();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<CoCodeConnectAccountPageUrl>("cocode-connect");
  const current =
    COCODE_CONNECT_ACCOUNT_PAGES.find((entry) => entry.url === page) ??
    COCODE_CONNECT_ACCOUNT_PAGES[0];
  if (!current) return { open: null, portals: null };

  const portals = (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>
            <T>Account</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex gap-2">
            {COCODE_CONNECT_ACCOUNT_PAGES.map((entry) => (
              <Button
                key={entry.url}
                type="button"
                variant={entry.url === current.url ? "secondary" : "ghost"}
                onClick={() => setPage(entry.url)}
              >
                {entry.icon}
                {m(entry.label)}
              </Button>
            ))}
          </div>
          {current.content}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );

  const openPage = (next: CoCodeConnectAccountPageUrl = "cocode-connect") => {
    setPage(next);
    setOpen(true);
  };

  return { open: isSignedIn ? openPage : null, portals };
}
