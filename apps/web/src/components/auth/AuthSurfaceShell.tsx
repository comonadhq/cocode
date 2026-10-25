import type { ReactNode } from "react";

import { APP_DISPLAY_NAME } from "../../branding";
import { StandalonePage } from "../ui/standalone-page";

export function AuthSurfaceShell({ children }: { readonly children: ReactNode }) {
  return (
    <StandalonePage
      tone="brand"
      masthead={
        <header className="border-b border-border bg-card text-foreground">
          <div className="flex items-center gap-2 px-5 py-4 sm:px-6">
            <span className="size-1.5 rounded-full bg-foreground" aria-hidden />
            <p className="brand-tag text-muted-foreground">{APP_DISPLAY_NAME}</p>
          </div>
        </header>
      }
    >
      {children}
    </StandalonePage>
  );
}
