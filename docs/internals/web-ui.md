# Web UI

## Primitives

Controls come from [`components/ui`](../../apps/web/src/components/ui).
[AGENTS.md](../../AGENTS.md#taste) says how to use and extend them.

Don't style a raw `<button>`, `<input>`, `<select>`, or `<textarea>` to look like a control a
primitive provides. Raw elements are right when the element isn't that control: semantic rows, tabs,
resize handles, swatches, editor surfaces, anything whose behavior or geometry differs by design.

## Styles

Style with Tailwind classes in the component that renders the element.

- Global CSS, in [`index.css`](../../apps/web/src/index.css) or any other stylesheet, is only for
  what classes on the owning component can't express: generated Markdown or imperative DOM, custom
  elements and shadow roots, animations, runtime theme variables, and browser or Electron
  integration.
- No `style={{ ... }}` or inline `<style>` for static values a class covers. Values computed at
  runtime are fine.
- Theme-only rules use `@variant dark` and `@variant light`, not `.dark` selectors.

## Text direction

Names, titles and comments can be right to left in any interface language. `truncate`,
`line-clamp-*`, tooltips, `Input` and `Textarea` already follow the first letter of their text, so a
call site is readable without a `dir`. Code and monospace text stay left to right.

- Set `dir="ltr"` on a path, file name, command or branch that is not monospace, in a field (a
  search over them too) or cut off on screen. Otherwise a right-to-left folder name moves the file
  name in front of it.
- Set `dir="auto"` on cut-off text that people or agents write. The default is only a fallback
  there: on right-to-left text Safari draws its ellipsis over the first letters. A file name alone in
  a narrow spot, such as a tab, also uses `auto`, or its first word is what gets cut. A wrapped
  tooltip has no ellipsis and needs nothing, nor do `Input` and `Textarea`.

Set `dir={textDirection(text)}` where the first letter is a poor guide or the default does not reach:

- Thread, issue and pull request titles, which often open with an English term. `textDirection` goes
  by most of the words.
- A name inside a longer line, as in "project · machine". Wrap it in `<bdi>` so it cannot reorder
  the text around it.
- Prose that wraps without a clamp.

A `dir` on the element or an ancestor below `<body>` turns the default off; `Input`, `Textarea` and
`TooltipPopup` only look at their own. A field's own side padding flips with its text, so space
reserved for an icon beside it uses `pl`/`pr`, not `ps`/`pe`.

## Composition

The composer banners are the reference.

- [`ComposerBanner.tsx`](../../apps/web/src/components/chat/ComposerBanner.tsx) exports one object
  of small slots. Slots own their classes, take `className`, and spread the rest of their props,
  merging classes with `cn`. Variants and density are props on `Root`. A slot that needs a control
  renders `Button`.
- [`ComposerBannerStack.tsx`](../../apps/web/src/components/chat/ComposerBannerStack.tsx) composes
  the slots and owns only stack behavior: priority, expand and collapse, dismiss transitions.

Build new UI the same way. Compose or extend a component instead of copying its markup and classes.
When a call site repeats a treatment another one already uses, make it a variant or a slot on the
shared component. A new composer banner or notice uses the `ComposerBanner` slots.

## Desktop thread windows

[ThreadPopoutHost](../../apps/web/src/components/ThreadPopoutHost.tsx) renders the thread in a
second document through a React portal. Both windows share the connection, draft and pending
sends. Keep one editor for each thread. A second editor can overwrite the same draft.

The JavaScript globals still refer to the main window. Use
[`useOwnerWindow()`](../../apps/web/src/lib/ownerWindow.ts) or the element's `ownerDocument`
for keyboard events, selection, focus and panel dimensions. Otherwise a shortcut in the main
window can act on another thread. A window can close while an action waits for confirmation.
Keep the dialog in the window that requested it and cancel the action when that window closes.
Use the UI primitives or `usePortalContainer()` for popups.

`instanceof ShadowRoot` can fail in a thread window: Chromium may collect a shadow root's JavaScript
object and recreate it as that window's `ShadowRoot`. Check roots with `isShadowRootOfAnyWindow()`.

Electron keeps the main renderer active while a thread window is open. Background throttling
can freeze both windows when the main window moves behind another app.

## Handlers in large components

V8 gives every closure created in one render a single shared scope. A memoized handler keeps
the scope of the render that created it, and that scope holds the other memoized values of that
render. When handlers in one component change at different times, each keeps an older scope that
holds older handlers, and old renders, with their server config and thread data, stay in memory
for as long as the component is mounted. React Compiler's memoized closures do the same.

In large, long-lived components such as `ChatView` and `ChatComposer`, write handlers as plain
functions and wrap them with [`useStableCallback`](../../apps/web/src/hooks/useStableCallback.ts)
only where they leave the component: props, hook dependency arrays, and effect or memo bodies.
Calls inside the component keep the plain function, so work that resumes after an `await` still
acts on the render it started in. A function that a child calls during render, or after an
`await`, comes from a module-level factory memoized on its inputs, so its closure keeps only
those inputs.

## React Compiler

The compiler memoizes a component or hook only when it can prove the code follows React's rules.
Anything it can't prove, such as reading a ref during render or calling `setState` from an effect,
makes it skip the whole function without a build error. Lint reports each skip as a
`react(...)` warning with the note "React Compiler skipped optimizing this component or hook".

Every file under `apps/web/src` must compile. Lint makes those rules errors there, and
`cocode/no-manual-memo` rejects `useMemo` and `useCallback`, which the compiler makes redundant;
no upstream rule bans them outright. It also rejects `"use memo"`. The compiler withholds a cache
scope when a value reaches plain function calls on both sides of a hook call. A `"use memo"`
helper forces one, but hides the ordering problem. Fix the order instead: plain uses of a value go
before the hook, or the helper is inlined. A `use*` helper that calls no hook is compiled as a
plain function and caches nothing, so a derived-value helper reads its source hook itself instead
of taking the value as an argument. `cocode/no-hookless-use-function` rejects a `use*` function
that calls no hook. Lint misses some bailouts, notably `try` with `finally` and
`throw` inside `try`, so [`reactCompilerCoverage.test.ts`](../../apps/web/src/reactCompilerCoverage.test.ts)
compiles every file and fails on any skip. Async handlers rarely need `try`: an
atom command settles into a result, so cleanup can follow the `await`. `useStableCallback` still
marks handlers that leave a large component, as described above.
