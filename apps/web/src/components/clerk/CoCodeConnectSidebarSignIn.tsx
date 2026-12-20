import { T, useGT, useMessages } from "gt-react";
import { LogInIcon } from "lucide-react";

import { requestSignInDialog, useAuth } from "../../auth/AuthProvider";
import { hasCloudPublicConfig } from "../../cloud/publicConfig";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "../ui/sidebar";
import {
  COCODE_CONNECT_ACCOUNT_PAGES,
  useCoCodeConnectAccountPage,
} from "./CoCodeConnectAccountPages";

export function CoCodeConnectSidebarSignIn() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredCoCodeConnectSidebarSignIn />;
}

export function CoCodeConnectSidebarAvatar() {
  if (!hasCloudPublicConfig()) return null;

  return <ConfiguredCoCodeConnectSidebarAvatar />;
}

function ConfiguredCoCodeConnectSidebarAvatar() {
  const { isLoaded, isSignedIn, email, signOut } = useAuth();
  const account = useCoCodeConnectAccountPage();
  const gt = useGT();
  const m = useMessages();

  if (!isLoaded || !isSignedIn) return null;

  return (
    <>
      <Menu>
        <MenuTrigger render={<SidebarMenuButton />}>
          <span className="max-w-32 truncate">{email ?? gt`Account`}</span>
        </MenuTrigger>
        <MenuPopup>
          {COCODE_CONNECT_ACCOUNT_PAGES.map((page) => (
            <MenuItem key={page.url} onClick={() => account.open?.(page.url)}>
              {m(page.label)}
            </MenuItem>
          ))}
          <MenuItem onClick={() => void signOut()}>
            <T>Sign out</T>
          </MenuItem>
        </MenuPopup>
      </Menu>
      {account.portals}
    </>
  );
}

function ConfiguredCoCodeConnectSidebarSignIn() {
  const { isLoaded, isSignedIn } = useAuth();

  if (!isLoaded || isSignedIn) return null;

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
