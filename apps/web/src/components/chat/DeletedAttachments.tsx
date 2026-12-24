import type { RemovedThreadAttachment } from "@cocode/contracts/threadAttachments";
import { useGT } from "gt-react";
import { FileXIcon, ImageOffIcon } from "lucide-react";

export function DeletedAttachments({
  removed,
}: {
  readonly removed: ReadonlyArray<RemovedThreadAttachment> | undefined;
}) {
  const gt = useGT();
  if (!removed?.length) return null;
  return (
    <div className="flex flex-wrap gap-2 font-sans">
      {removed.map(({ key, kind }) => (
        <span
          key={key}
          data-deleted-attachment
          className="inline-flex items-center gap-1.5 rounded-md border border-border/40 bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        >
          {kind === "image" ? (
            <ImageOffIcon aria-hidden className="size-3.5 shrink-0" />
          ) : (
            <FileXIcon aria-hidden className="size-3.5 shrink-0" />
          )}
          {kind === "image" ? gt`Image deleted` : gt`File deleted`}
        </span>
      ))}
    </div>
  );
}
