import { ServerIcon, SmartphoneIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { useAuth } from "../../auth/AuthProvider";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { MobileClientsUserProfilePage } from "./MobileClientsUserProfilePage";
import { T3ConnectUserProfilePage } from "./T3ConnectUserProfilePage";

export const T3_CONNECT_ACCOUNT_PAGES = [
  {
    label: "Mobile clients",
    url: "mobile-clients",
    icon: <SmartphoneIcon className="size-4" />,
    content: <MobileClientsUserProfilePage />,
  },
  {
    label: "T3 Connect",
    url: "t3-connect",
    icon: <ServerIcon className="size-4" />,
    content: <T3ConnectUserProfilePage />,
  },
] as const;

export function useT3ConnectAccountPage(): {
  readonly open: (() => void) | null;
  readonly portals: ReactNode;
} {
  const { isSignedIn } = useAuth();
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<(typeof T3_CONNECT_ACCOUNT_PAGES)[number]["url"]>("t3-connect");
  const current =
    T3_CONNECT_ACCOUNT_PAGES.find((entry) => entry.url === page) ?? T3_CONNECT_ACCOUNT_PAGES[0];
  if (!current) return { open: null, portals: null };

  const portals = (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogPopup>
        <DialogHeader>
          <DialogTitle>Account</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="flex gap-2">
            {T3_CONNECT_ACCOUNT_PAGES.map((entry) => (
              <Button
                key={entry.url}
                type="button"
                variant={entry.url === current.url ? "secondary" : "ghost"}
                onClick={() => setPage(entry.url)}
              >
                {entry.icon}
                {entry.label}
              </Button>
            ))}
          </div>
          {current.content}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );

  return { open: isSignedIn ? () => setOpen(true) : null, portals };
}
