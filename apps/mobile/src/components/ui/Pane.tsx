import { createContext, use } from "react";

export type PaneRole = "sidebar" | "content" | "inspector";

export const PaneContext = createContext<PaneRole | null>(null);

export function usePaneRole() {
  return use(PaneContext);
}
