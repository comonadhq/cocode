import type { RemovedThreadAttachment } from "@cocode/contracts/threadAttachments";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";

export function DeletedAttachments(props: {
  readonly removed: ReadonlyArray<RemovedThreadAttachment> | undefined;
  readonly alignEnd?: boolean;
}) {
  const gt = useGT();
  if (!props.removed?.length) return null;
  return (
    <View
      className={
        props.alignEnd ? "flex-row flex-wrap justify-end gap-2" : "flex-row flex-wrap gap-2"
      }
    >
      {props.removed.map(({ key, kind }) => (
        <View
          key={key}
          className="min-h-[44px] flex-row items-center gap-2 rounded-2xl border border-dashed border-border px-3.5 py-2"
        >
          <SymbolView
            name={kind === "image" ? "photo" : "doc"}
            size={16}
            tintColorClassName="accent-foreground-muted"
            type="monochrome"
          />
          <Text className="shrink text-sm text-foreground-muted">
            {kind === "image" ? gt`Image deleted` : gt`File deleted`}
          </Text>
        </View>
      ))}
    </View>
  );
}
