export const ROW_MIN_HEIGHT = { control: 44, item: 44 } as const;

export const READABLE_WIDTH_STYLE = undefined;

export function groupedListInsets(inInspector: boolean) {
  return { paddingHorizontal: inInspector ? 12 : 20, gap: 14 };
}
