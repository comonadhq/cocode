# Built-in browser

CoCode includes a built-in preview browser beside your conversation so you and your agents can inspect local dev servers, annotate UI issues, record flows, and test web apps without leaving the thread.

## Open and navigate

- Open the right panel in a thread and choose **Browser** (or click a running dev server in the thread's **Servers** list).
- **Local vs. remote**: On the desktop app, tabs for your local environment run natively. On web, mobile, or remote environments, tabs stream from the host's headless Chromium (~120 MB one-time download; see [Browser host setup](./remote-access.md#browser-host-setup)). On desktop, tabs you open for a remote environment can also load locally over the [preview tunnel](./remote-access.md#browser-on-a-remote-environment).
- **Passkeys**: Streamed tabs can't use passkeys from the device you're viewing on. If nothing answers a passkey sign-in or registration you start, it fails after about 30 seconds. Use another sign-in method or your own browser.
- **Find on page**: Press `mod+f` inside a desktop browser tab (or use its **⋮** menu if the page intercepts `mod+f`).
- **Default browser (macOS)**: You can set the desktop app as your [default web browser](./default-browser.md).

## Profiles, viewports, and settings

Configure defaults in **Settings → Browser**:

- **Browser profiles**: Maintain separate cookie/storage profiles and set a **Default browser profile**, or assign a **Project browser profile** per project so each project opens in its own signed-in session. Desktop users can copy signed-in cookies from Chrome, Safari, Firefox, Zen, or Helium ([Import browser sessions](./browser-import.md)).
- **Browser extensions**: Install Manifest V3 extensions per persistent browser profile from the Chrome Web Store (URL or 32-character ID), `.crx` or `.zip` archives, or unpacked directories. CoCode verifies extension signatures and asks you to confirm requested permissions before installing or approving permission-expanding updates. Incognito profiles never load extensions. On Linux hosts using the server browser with extensions, run `cocode browser setup --extensions` so full Chrome has an AppArmor profile and required shared libraries.
  - **Extensions menu & pinning**: Use the Extensions control in the browser bar to run extension popups (such as 1Password autofill), open extension options, toggle individual extensions, or pin frequently used extensions directly to the toolbar. On remote web and iOS clients, server browser extension popups stream interactively.
  - **Hard Stop & Resume**: Use **Hard Stop all** in the Extensions menu (or bind the `preview.toggleExtensionsHardStop` keybinding / run **Hard Stop or Resume browser extensions** from the Command Palette) to stop all extensions for the active profile immediately without losing your per-extension enabled choices. Use **Resume** to restart them.
  - **Desktop Native Messaging (opt-in)**: In **Settings → Browser → Browser extensions** for Desktop profiles, enable **Native messaging** to let installed extensions talk to verified local native hosts (such as the 1Password desktop app for Touch ID / biometric unlock). Native messaging is off by default and requires allowing CoCode in 1Password's browser integration allowlist.
- **Viewport, zoom & appearance**: Set **Default browser viewport** (fill, freeform, or phone/tablet presets with portrait/landscape rotation), **Default browser zoom**, and **Default browser appearance** (system/light/dark).
- **Links & search**: Configure **Open links in** and **Search engine**.

## Pick elements, annotate, and record

- **Element picker & annotations**: Pick elements or annotate regions on the page to attach them directly into the composer as inline context chips.
- **Screen recordings**: Record browser interactions directly from the tab toolbar. Configure **Browser recording frame rate**, **Show key presses in recordings**, and **Show mouse presses in recordings** in **Settings → Browser**.

## Agent browser access

Agents can open tabs, navigate, click, type, inspect accessibility snapshots, and take screenshots using CoCode's `preview_*` tools.

- Toggle **Settings → Browser → Agent browser access** (per environment or project override; takes effect when the next agent session starts).
- **Floating preview**: By default, agent-opened tabs float over chat, and closing the right panel floats its browser tab (**Settings → Browser → Auto-show floating preview**). Turn this off to open agent tabs in the right panel instead and to close the panel without a float.
- **Take control**: Click **Take control** before interacting with an agent's tab, and release control when you want the agent to resume.
