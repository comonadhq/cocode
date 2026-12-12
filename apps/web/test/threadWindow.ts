export function createThreadWindow(stack: DisposableStack) {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  stack.defer(() => frame.remove());
  const view = frame.contentWindow;
  if (!view) throw new Error("Missing thread window");
  return { frame, view };
}
