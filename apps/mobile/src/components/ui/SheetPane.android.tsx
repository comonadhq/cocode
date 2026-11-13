import { View } from "react-native";

import type { SheetPaneProps } from "./SheetPane.types";
export type { SheetPaneProps } from "./SheetPane.types";

export function SheetPane(props: SheetPaneProps) {
  return (
    <View collapsable={false} className="flex-1 bg-header">
      {props.children}
    </View>
  );
}
