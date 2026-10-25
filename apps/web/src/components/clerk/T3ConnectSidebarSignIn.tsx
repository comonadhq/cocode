import { LogInIcon } from "lucide-react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import { T3_CONNECT_ACCOUNT_PAGES, useT3ConnectAccountPage } from "./T3ConnectAccountPages";

export function T3ConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarSignIn />;
}

export function T3ConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredT3ConnectSidebarAvatar />;
}

function ConfiguredT3ConnectSidebarAvatar() {
  const { isLoaded, isSignedIn, email, signOut } = useAuth();
  const account = useT3ConnectAccountPage();

  if (!isLoaded || !isSignedIn) return null;

  return (
    <>
      <Menu>
        <MenuTrigger render={<SidebarMenuButton />}>
          <span className="max-w-32 truncate">{email ?? "Account"}</span>
        </MenuTrigger>
        <MenuPopup>
          {T3_CONNECT_ACCOUNT_PAGES.map((page) => (
            <MenuItem key={page.url} onClick={() => account.open?.()}>
              {page.label}
            </MenuItem>
          ))}
          <MenuItem onClick={() => void signOut()}>Sign out</MenuItem>
        </MenuPopup>
      </Menu>
      {account.portals}
    </>
  );
}

function ConfiguredT3ConnectSidebarSignIn() {
  const { isLoaded, isSignedIn } = useAuth();

  if (!isLoaded || isSignedIn) return null;

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton onClick={requestSignInDialog}>
          <LogInIcon />
          <span>Sign in to T3 Connect</span>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}
