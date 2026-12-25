import type { RemovedThreadAttachment } from "@cocode/contracts/threadAttachments";
import { useGT } from "gt-react";
import { FileXIcon, ImageOffIcon } from "lucide-react";

export function DeletedAttachment({ kind }: Pick<RemovedThreadAttachment, "kind">) {
  const gt = useGT();
  return (
    <span
      data-deleted-attachment
      className="inline-flex items-center gap-1.5 rounded-md border border-border/40 bg-muted/40 px-2 py-1 font-sans text-xs text-muted-foreground"
    >
      {kind === "image" ? (
        <ImageOffIcon aria-hidden className="size-3.5 shrink-0" />
      ) : (
        <FileXIcon aria-hidden className="size-3.5 shrink-0" />
      )}
      {kind === "image" ? gt`Image deleted` : gt`File deleted`}
    </span>
  );
}

export function DeletedAttachments({
  removed,
}: {
  readonly removed: ReadonlyArray<RemovedThreadAttachment> | undefined;
}) {
  if (!removed?.length) return null;
  return (
    <div className="flex flex-wrap gap-2">
      {removed.map(({ key, kind }) => (
        <DeletedAttachment key={key} kind={kind} />
      ))}
    </div>
  );
}
