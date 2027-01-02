# Built-in browser

Open **Browser** in the right panel or select a dev server in **Servers**. Use the toolbar to pick an element, annotate a region for your prompt, or record a flow. Press `mod+f` inside a desktop browser tab (or use its **⋮** menu) to find on page. Set viewport, recording options, default profile, and link handling in **Settings → Browser**.

Web and mobile stream tabs from the [host](./remote-access.md#browser-host-setup). Streamed tabs can't use your device's passkeys (passkey prompts time out after about 30 seconds). On desktop, [forward remote ports](./remote-access.md#browser-on-a-remote-environment) to use your own browser.

## Profiles, extensions, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**, or assign a **Project browser profile** per project so each project opens in its own signed-in session.
- **Browser extensions**: Install Manifest V3 extensions per persistent browser profile from the Chrome Web Store (URL or 32-character ID), `.crx` or `.zip` archives, or unpacked directories. CoCode verifies extension signatures and asks you to confirm requested permissions before installing or approving permission-expanding updates. Incognito profiles never load extensions. On Linux hosts using the server browser with extensions, run `cocode browser setup --extensions` so full Chrome has an AppArmor profile and required shared libraries.
  - **Extensions menu & pinning**: Use the Extensions control in the browser bar to run extension popups (such as 1Password autofill), open extension options, toggle individual extensions, or pin frequently used extensions directly to the toolbar. On remote web and iOS clients, server browser extension popups stream interactively.
  - **Hard Stop & Resume**: Use **Hard Stop all** in the Extensions menu (or bind the `preview.toggleExtensionsHardStop` keybinding / run **Hard Stop or Resume browser extensions** from the Command Palette) to stop all extensions for the active profile immediately without losing your per-extension enabled choices. Use **Resume** to restart them.
  - **Desktop Native Messaging (opt-in)**: In **Settings → Browser → Browser extensions** for Desktop profiles, enable **Native messaging** to let installed extensions talk to verified local native hosts (such as the 1Password desktop app for Touch ID / biometric unlock). Native messaging is off by default and requires allowing CoCode in 1Password's browser integration allowlist.
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Agent browser access

**Settings → Browser → Agent browser access** applies to the next agent session for the environment or project. Turning it off leaves explicit [Claude in Chrome](./providers-claude.md#claude-in-chrome) settings intact.

- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Choose **Take control** before interacting with an agent's tab, then release it to resume.

## Import browser sessions

Close the source browser. In desktop **Settings → Browser → Browser profiles → Add profile**, choose **Import from** and approve any keyring prompt. This copies cookies once. Some sites require another sign-in. Check agent access before importing signed-in sessions.

- **macOS (Safari)**: Requires temporary **Full Disk Access** (grant in System Settings, quit/reopen CoCode if macOS requires it, then reopen the import wizard). You can revoke Full Disk Access afterward.
- Partitioned cookies are skipped on all platforms. Administrators can disable cookie import via [managed policy](./managed-policy.md#other-capabilities).

## Default browser on macOS

Select CoCode in **System Settings → Desktop & Dock → Default web browser**. Switch back there too. Links open in the active browser panel or a new no-project thread.
