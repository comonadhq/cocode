import { T } from "gt-react";
import { LogInIcon } from "lucide-react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";

export function CoCodeConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredCoCodeConnectSidebarSignIn />;
}

function ConfiguredCoCodeConnectSidebarSignIn() {
  const { isLoaded, isSignedIn, authConfirmed } = useAuth();

  if (!isLoaded || !authConfirmed || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={requestSignInDialog}>
          <LogInIcon />
          <span>
            <T>Sign in to CoCode Connect</T>
          </span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
