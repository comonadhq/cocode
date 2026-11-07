import type { ReactNode } from "react";

export function WorkspaceSidebarColumn(props: {
  readonly width: number;
  readonly children: ReactNode;
}) {
  return <>{props.children}</>;
}
