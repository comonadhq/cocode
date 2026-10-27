/** First segment, an ellipsis, then the last two. Shorter paths stay whole. */
export function middleTruncatePath(path: string): string {
  const slash = path.includes("\\") && !path.includes("/") ? "\\" : "/";
  const segments = path.split(/[\\/]/).filter((segment) => segment.length > 0);
  if (segments.length <= 3) return path;
  const first = segments[0] ?? "";
  const last = segments.slice(-2).join(slash);
  const prefix = path.startsWith(slash) ? slash : "";
  return `${prefix}${first}${slash}…${slash}${last}`;
}

export function diffTitlePath(title: HTMLElement): string {
  return title.getAttribute("data-full-path") ?? title.textContent?.trim() ?? "";
}

interface PathTitle {
  textContent: string | null;
  title: string;
  getAttribute(name: string): string | null;
  setAttribute(name: string, value: string): void;
}

function isPathTitle(node: unknown): node is PathTitle {
  return (
    typeof node === "object" &&
    node !== null &&
    "getAttribute" in node &&
    "setAttribute" in node &&
    "textContent" in node
  );
}

/** Visible label is the shortened path. title and aria-label keep the full one. */
function applyMiddleTruncatedPath(title: PathTitle): void {
  const stored = title.getAttribute("data-full-path");
  const text = title.textContent ?? "";
  const full =
    stored !== null && (text === stored || text === middleTruncatePath(stored)) ? stored : text;
  if (full.length === 0) return;
  title.setAttribute("data-full-path", full);
  title.title = full;
  title.setAttribute("aria-label", full);
  const shown = middleTruncatePath(full);
  if (text !== shown) title.textContent = shown;
}

export function applyMiddleTruncatedPaths(root: ParentNode): void {
  // Pierre paints file titles inside the container shadow root.
  const shadow = (root as { readonly shadowRoot?: ParentNode | null }).shadowRoot;
  const scope = shadow ?? root;
  for (const node of scope.querySelectorAll("[data-title]")) {
    if (isPathTitle(node)) applyMiddleTruncatedPath(node);
  }
}
