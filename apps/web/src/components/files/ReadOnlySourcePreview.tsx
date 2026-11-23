import { File, type FileOptions, Virtualizer } from "@pierre/diffs/react";
import { type ClipboardEvent, useEffect, useRef, useState } from "react";

import { DiffWorkerPoolProvider } from "~/components/DiffWorkerPoolProvider";
import { useClientSettings } from "~/hooks/useSettings";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { resolveDiffThemeName } from "~/lib/diffRendering";
import { PREFERRED_HIGHLIGHTER } from "~/lib/syntaxHighlighting";

import { FILE_LINK_REVEAL_UNSAFE_CSS } from "./fileSurfaceChrome";
import { SourceSelection } from "./sourceSelection";

export default function ReadOnlySourcePreview(props: {
  readonly name: string;
  readonly text: string;
  readonly cacheKey?: string;
  readonly onPostRender?: FileOptions<unknown, undefined>["onPostRender"];
  /** A preview's own wrap toggle; omitted follows the word wrap setting. */
  readonly wordWrap?: boolean;
  /** Files with more lines than this render without highlighting; omitted keeps Pierre's limit. */
  readonly tokenizeMaxLength?: number;
}) {
  const resolvedTheme = useRenderedAppearance();
  const defaultWordWrap = useClientSettings((settings) => settings.wordWrap);
  const wordWrap = props.wordWrap ?? defaultWordWrap;
  const wrapper = useRef<HTMLDivElement>(null);
  const [selection] = useState(() => new SourceSelection());
  const { name, text, cacheKey } = props;
  const source = { name, text, cacheKey };
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- follows native selection changes and drag releases outside the file preview
  useEffect(() => {
    const source = { name, text, cacheKey };
    const root = () => wrapper.current?.querySelector("diffs-container")?.shadowRoot;
    const sync = () => {
      const shadowRoot = root();
      if (shadowRoot) selection.sync(shadowRoot, source);
    };
    const release = () => {
      const shadowRoot = root();
      if (shadowRoot) selection.release(shadowRoot, source);
    };
    document.addEventListener("selectionchange", sync);
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    return () => {
      document.removeEventListener("selectionchange", sync);
      window.removeEventListener("pointerup", release, true);
      window.removeEventListener("pointercancel", release, true);
    };
  }, [selection, name, text, cacheKey]);
  const copySelection = (event: ClipboardEvent<HTMLDivElement>) => {
    const root = event.currentTarget.querySelector("diffs-container")?.shadowRoot;
    const copied = root ? selection.copy(root, source) : undefined;
    if (copied === undefined) return;
    event.clipboardData.setData("text/plain", copied);
    event.preventDefault();
  };
  const onPostRender: NonNullable<typeof props.onPostRender> = (node, instance, phase) => {
    if (phase !== "unmount" && node.shadowRoot) selection.render(node.shadowRoot, source);
    return props.onPostRender?.(node, instance, phase);
  };
  return (
    <DiffWorkerPoolProvider>
      <div
        ref={wrapper}
        className="contents"
        onCopy={copySelection}
        onPointerDown={(event) => selection.press(event.button !== 0 || event.shiftKey)}
        onScrollCapture={(event) => {
          const root = event.currentTarget.querySelector("diffs-container")?.shadowRoot;
          if (root) selection.sync(root, source);
        }}
      >
        <Virtualizer
          // Not keyed on the text: a file that grows or finishes downloading keeps its scroll position.
          key={`${props.name}:${resolvedTheme}`}
          className="file-preview-virtualizer min-h-0 flex-1 overflow-auto"
          config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
        >
          <File
            file={{
              name: props.name,
              contents: props.text,
              ...(props.cacheKey ? { cacheKey: props.cacheKey } : {}),
            }}
            options={{
              disableFileHeader: true,
              overflow: wordWrap ? "wrap" : "scroll",
              theme: resolveDiffThemeName(resolvedTheme),
              preferredHighlighter: PREFERRED_HIGHLIGHTER,
              ...(props.tokenizeMaxLength === undefined
                ? {}
                : { tokenizeMaxLength: props.tokenizeMaxLength }),
              themeType: resolvedTheme,
              unsafeCSS: FILE_LINK_REVEAL_UNSAFE_CSS,
              onPostRender,
            }}
            className="min-h-full"
          />
        </Virtualizer>
      </div>
    </DiffWorkerPoolProvider>
  );
}
