/** Material's 48dp touch target and 56dp one-line list item. */
export const ROW_MIN_HEIGHT = { control: 48, item: 56 } as const;

export const READABLE_WIDTH_STYLE = { width: "100%", maxWidth: 720, alignSelf: "center" } as const;

export function groupedListInsets(_inInspector: boolean) {
  return { paddingHorizontal: 8, gap: 8 };
}
