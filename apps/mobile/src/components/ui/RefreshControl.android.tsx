import { use } from "react";
// oxlint-disable-next-line eslint/no-restricted-imports -- The wrapper every screen must use.
import { RefreshControl as NativeRefreshControl } from "react-native";
import { View, type RefreshControlProps } from "react-native";

import { BottomSheetContext } from "./BottomSheetContext";

export function RefreshControl(props: RefreshControlProps) {
  if (use(BottomSheetContext)) {
    return (
      <View collapsable={false} style={props.style}>
        {props.children}
      </View>
    );
  }
  return <NativeRefreshControl {...props} />;
}
