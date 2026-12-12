import type { ReactNode } from "react";

import type { AppSymbolName } from "./AppSymbol";

export interface TreeRowStop {
  readonly accessibilityLabel: string;
  readonly disabled: boolean;
  readonly onPress: () => void;
}

export interface TreeRowProps {
  readonly level: number;
  readonly leading: ReactNode;
  readonly title: string;
  readonly meta?: ReactNode;
  readonly footer?: ReactNode;
  readonly branch?: { readonly last: boolean; readonly active: boolean } | null;
  readonly stem?: { readonly active: boolean } | null;
  readonly onPress?: () => void;
  readonly disclosure?: AppSymbolName;
  readonly accessibilityRole?: "link" | "button";
  readonly accessibilityLabel?: string;
  readonly accessibilityHint?: string;
  readonly accessibilityState?: { readonly expanded?: boolean };
  readonly stop?: TreeRowStop | null;
}

export interface TreeBranchProps {
  readonly level: number;
  readonly continues: boolean;
  readonly active: boolean;
  readonly children: ReactNode;
}
