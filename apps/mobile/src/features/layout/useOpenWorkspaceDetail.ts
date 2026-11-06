import { StackActions, useNavigation } from "@react-navigation/native";
import { Platform } from "react-native";

import { useSelectWorkspaceDetail } from "./workspace/useSelectWorkspaceDetail";
import type { WorkspaceDetail, WorkspaceDetailSheet } from "./workspace/workspace-detail-selection";

export function useOpenWorkspaceDetail() {
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  return (detail: WorkspaceDetail, sheet?: WorkspaceDetailSheet) => {
    if (Platform.OS === "android") selectDetail(detail, sheet);
    else if (sheet) navigation.navigate(sheet.name, sheet.params);
    else navigation.dispatch(StackActions.push(detail.name, detail.params));
  };
}
