import type { ReactNode } from "react";

export interface ContentBandProps {
  readonly tone?: "card" | "warning";
  readonly spacing?: "compact" | "roomy";
  readonly children: ReactNode;
}

export interface ContentStatusProps {
  readonly title?: string;
  readonly detail: string;
  readonly loading?: boolean;
}
