# Appearance and themes

In **Settings → Appearance**, choose light, dark, or system mode and a theme for each. Press `Cmd+Option+A` (macOS) or `Ctrl+Alt+A` (Linux) to open the theme picker, or `Cmd+Option+Shift+A` / `Ctrl+Alt+Shift+A` to cycle modes. Mobile keeps separate themes and font settings and does not follow environment themes.

- Enable **Composer context** on web or desktop to keep branch and worktree controls visible after the first message.
- Enable **Render math** on each device for LaTeX (`$…$`, `$$…$$`, `\(…\)`, `\[…\]`, and fenced `math` blocks) in agent replies and Markdown previews. Currency such as `$5 and $10` stays plain text; escape other literal dollar signs with `\$`.
- Set **Panel animations** to zero for instant transitions (default), or adjust up to 400 ms unless OS reduced motion is enabled.

## Custom themes

On web and desktop, choose **Create theme** in **Settings → Appearance** to edit a palette, import a CoCode or VS Code theme, or export your theme as JSON.

In the web or desktop theme editor, choose an image under **Chat wallpaper** (static PNG, JPEG, or WebP up to 4 MB). If the editor offers several environments, select where to store it and save the theme. Choose **Remove wallpaper** and save again to clear it. Theme exports contain the palette and custom CSS; each browser or desktop client keeps its wallpaper selection.

On mobile, choose **Add theme** in **Settings → Appearance** to create a theme, or to add a CoCode or VS Code theme from a file or copied JSON. It stays on that device. Custom CSS and syntax colors do not apply on mobile.

### Custom CSS

Open **Custom CSS** in the theme editor for styling beyond palette colors. **Shared CSS** applies in both appearances, while **Light CSS** and **Dark CSS** apply in their own appearance. Custom CSS is saved with the theme and included in exports.

- Target `data-slot` and other `data-` attributes (such as `[data-chat-header]` or `[data-slot="button"]`) rather than class names, which change between releases.
- The combined CSS limit is 100 KB. Styles can use local fragments, static raster images, and simple inline SVG shapes with local gradients; external resource loading is blocked. Use **Chat wallpaper** for a full-size background image.
- **Recovery**: If custom CSS hides something you need, run `cocode theme set cocode` on the server or press `Cmd+Option+A` / `Ctrl+Alt+A` to switch themes.

Ask a **Full access** agent to publish an environment theme or arrange sidebar rows. Change rows afterward under **Settings → Appearance** (or **Settings → Thread rows** on mobile).

## Environment themes

Environment themes come from the server serving your web app or the desktop app's local environment (or local [background service](./background-service.md) when the built-in local environment is off). Hosted `code.comonad.co.uk` and remote connections do not apply them.

Select a published theme in **Settings → Appearance** to track server updates, or **Duplicate** it for an independent editable copy.

Manage the server default from the CLI (run on the server):

```bash
cocode theme set nightfall   # Set default and switch connected/reconnecting clients once
cocode theme set cocode      # Restore the stock palette while keeping appearance mode
cocode theme clear           # Remove the default without changing current client themes
cocode theme show            # List the default and all published themes
```

### Publish a theme

Save an exported theme JSON into `~/.cocode/userdata/themes/` on the server (or `themes/` under your custom state directory). The filename sets the theme ID (e.g. `nightfall.json` → `cocode theme set nightfall`). Avoid reserved IDs (`system`, `light`, `dark`, or built-in theme IDs).

To publish a wallpaper with a theme, place a static PNG, JPEG, or WebP image (up to 4 MB) alongside the JSON file with the same base name (e.g. `nightfall.png`).

You can also use a minimal palette format—CoCode generates the remaining tokens:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Use `css` for shared styles and `cssVariants.light` or `cssVariants.dark` for one appearance. Write updates atomically (temp file + rename) so clients never read a partial file. Invalid files are not published.
