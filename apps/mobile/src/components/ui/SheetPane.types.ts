import type { ReactNode } from "react";

export interface SheetPaneProps {
  readonly surface?: "sheet" | "screen";
  readonly children: ReactNode;
}
