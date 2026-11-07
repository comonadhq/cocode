import { useNativeWorkspaceColumnsSupported } from "../../native/NativeWorkspaceColumns";
import { withNativeGlassHeaderItem } from "./native-glass-header-items";
import { useSidebarToggle } from "./useSidebarToggle";

export function useWorkspaceSidebarHeaderItem() {
  const usesNativeWorkspaceColumns = useNativeWorkspaceColumnsSupported();
  const toggle = useSidebarToggle();
  if (!toggle) return null;
  return withNativeGlassHeaderItem({
    axisBehavior: usesNativeWorkspaceColumns ? "horizontalOnly" : undefined,
    accessibilityLabel: toggle.accessibilityLabel,
    icon: { name: toggle.icon, type: "sfSymbol" as const },
    identifier: "thread-left-sidebar",
    label: toggle.accessibilityLabel,
    onPress: toggle.onPress,
    type: "button" as const,
  });
}
