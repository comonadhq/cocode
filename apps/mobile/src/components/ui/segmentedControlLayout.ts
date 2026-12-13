type SegmentFrame = { readonly width: number; readonly offset: number };

export function segmentFrames(
  innerWidth: number,
  widths: readonly (number | undefined)[],
): readonly SegmentFrame[] {
  if (innerWidth <= 0 || widths.length === 0) return [];
  const equalWidth = innerWidth / widths.length;
  const measured = widths.filter((width) => width !== undefined);
  if (measured.length !== widths.length || measured.every((width) => width <= equalWidth)) {
    return widths.map((_, index) => ({ offset: index * equalWidth, width: equalWidth }));
  }
  const naturalWidth = measured.reduce((total, width) => total + width, 0);
  const slack = (innerWidth - naturalWidth) / measured.length;
  let offset = 0;
  return measured.map((labelWidth) => {
    const width = slack >= 0 ? labelWidth + slack : (labelWidth / naturalWidth) * innerWidth;
    const frame = { offset, width };
    offset += width;
    return frame;
  });
}

export function selectionFrame(frames: readonly SegmentFrame[], position: number, rtl: boolean) {
  "worklet";
  const index = Math.max(0, Math.min(frames.length - 1, position));
  const lower = Math.floor(index);
  const start = frames[lower];
  if (!start) return { width: 0, translateX: 0 };
  const end = frames[lower + 1] ?? start;
  const progress = index - lower;
  const offset = start.offset + (end.offset - start.offset) * progress;
  return {
    width: start.width + (end.width - start.width) * progress,
    translateX: rtl ? -offset : offset,
  };
}
