# Appearance and themes

On web and desktop, open **Settings → Appearance** to choose a theme and follow the system
appearance or stay in light or dark mode. To use different themes for light and dark mode, select
the corresponding preview within each theme. Appearance preferences are saved separately on each
device or browser.

On web and desktop, use **Change theme** in the command palette to select a theme without leaving chat.
Press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on Linux to open the theme picker directly.
Use **Change appearance** in the command palette to choose System, Light, or Dark independently of
the theme. **Cmd+Option+Shift+A** on macOS or **Ctrl+Alt+Shift+A** on Linux cycles through
those modes. Customize these shortcuts under **Settings → Keybindings**.

On mobile, open **Settings → Appearance**. Mobile has its own themes and text,
code, and terminal preferences. It does not follow environment themes or defaults.

On Android 12 or newer, choose the **Material You** theme in Appearance to use colors from
your wallpaper. Selecting another theme replaces those colors. Like other themes, Material You
can be selected separately for light and dark appearances.
Android uses **Material You Layout** by default unless you have turned it off in Appearance.
It changes shapes, spacing, and controls independently
of the selected theme.

## Composer context

Git-backed projects show branch and worktree controls below the composer while you create a thread.
The controls retreat as the composer docks after you send the first message.

Turn on **Composer context** to keep those controls visible after the thread starts. This preference
applies to the web and desktop clients.

## Math

Turn on **Render math** in **Settings → Appearance** to typeset LaTeX in messages and Markdown
previews on web, desktop, and mobile. It reads `$…$`, `$$…$$`, `\(…\)`, and `\[…\]`, outside of code.
Fenced `math` blocks also render. Formulas work in tables, including absolute-value bars.
Dollar amounts such as `$5 and $10` stay text; write `\$` to keep any other dollar sign literal.
Wide formulas scroll horizontally while the surrounding text wraps. Copying a formula or
exporting a table preserves the TeX.

The composer keeps TeX source editable, including when rich text is enabled. The Render math
preference is saved separately on each device.

## Motion

The main sidebar, right panel, and terminal drawer open and close immediately by default. Move the
**Panel animations** slider above 0 ms to add motion, up to 400 ms, unless reduced motion is enabled
in your operating system. Moving between threads always snaps to the selected thread's panel state
without replaying its transitions.

## Custom themes

On web and desktop, choose **Create theme** to adjust a palette, or import a CoCode or VS Code
theme. The theme editor's color picker lets you select an area of the app to find the color to
change. Export your theme as JSON to share it.

In the web or desktop theme editor, choose an image under **Chat wallpaper**. If the editor
offers several environments, select where to store it. Save the theme to apply the image.
You can use static PNG, JPEG, or WebP images up to 4 MB.

To clear the image, choose **Remove wallpaper**. Save the theme again.
Theme exports contain the palette and custom CSS. Each browser or desktop client keeps its wallpaper selection.

Open **Custom CSS** in the theme editor to change the web or desktop app beyond its colors.
**Shared CSS** applies in both appearances. **Light CSS** and **Dark CSS** apply in their own appearance.
The editor previews safe changes. Choose **Cancel** to restore the previous look.

The combined CSS limit is 100 KB. Styles can use local fragments, static raster images, and simple
inline SVG shapes with local gradients. Use **Chat wallpaper** to select or upload a background image.

## Environment themes

Environment themes and defaults come from the server serving your web app or the desktop app's
main local environment. With the desktop app's local environment off, they come from the
[background service](./background-service.md) on the same machine while the app is connected to
it. code.comonad.co.uk and other connections do not use them.

Select a published theme in **Settings → Appearance** to follow its palette as the server updates
it. **Duplicate** makes an independent copy you can edit. A saved custom theme with the same ID
takes precedence. If the server stops publishing the selected theme, CoCode falls back to its
standard theme.

The command applies to the server's web app and the desktop app using the same CoCode home.
Run it on the server.

```bash
cocode theme set nightfall
```

Clients that are offline apply it when they reconnect. Each client applies the setting once;
choosing another theme afterward sticks until the next `cocode theme set`. Run the command again to
reapply it, even if the name is unchanged.

Run `cocode theme set cocode` to restore the stock palette while keeping the client's appearance
mode. `cocode theme clear` removes the default. Clients keep their current theme after a clear.
`cocode theme show` lists the default and published themes.

### Publish a theme

Save a theme exported from CoCode into `~/.cocode/userdata/themes/` on the server, or the `themes`
directory under your custom state directory. The filename supplies the theme ID: `nightfall.json`
can be selected with `cocode theme set nightfall`. Keep the filename stable when updating its colors.
Do not use `system`, `light`, `dark`, or a built-in theme's ID.

To publish a wallpaper with a theme, place a static image alongside the JSON file. Use the same
name, such as `nightfall.png`. The server accepts PNG, JPEG, and WebP images up to 4 MB.

For an integration that generates a palette, this shorter format also works:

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

Set `appearance` to `light` or `dark` and supply hex colors for `canvas` and `accent`. CoCode
generates the rest. The optional `colors` overrides use the names in the theme editor's advanced
view. Use `css` for shared styles and `cssVariants.light` or `cssVariants.dark` for one appearance.

Write updates to a temporary file and rename it into place so clients never read a partial theme.
Invalid files are not published.
