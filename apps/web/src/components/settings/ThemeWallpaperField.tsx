import { AuthSettingsWriteScope } from "@cocode/contracts/auth";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import { THEME_WALLPAPER_MAX_BYTES } from "@cocode/contracts/themeWallpaper";
import { T, useGT } from "gt-react";
import { useRef, useState, type ChangeEvent } from "react";

import { randomUUID } from "../../lib/utils";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { decodeThemeWallpaper } from "../../themeWallpaperAssets";
import type { UploadedThemeWallpaper } from "../../themeWallpaperStorage";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export type ThemeWallpaperDraft =
  | { readonly kind: "keep" }
  | { readonly kind: "clear" }
  | Readonly<{
      kind: "upload";
      wallpaper: UploadedThemeWallpaper;
      bytes: Uint8Array;
      image: Blob;
      name: string;
    }>;

export function ThemeWallpaperField({
  saved,
  draft,
  disabled,
  reading,
  onChange,
  onReadingChange,
}: {
  readonly saved: UploadedThemeWallpaper | null;
  readonly draft: ThemeWallpaperDraft;
  readonly disabled: boolean;
  readonly reading: boolean;
  readonly onChange: (draft: ThemeWallpaperDraft) => void;
  readonly onReadingChange: (reading: boolean) => void;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const primary = usePrimaryEnvironmentId();
  const authorized = useEnvironmentsWithScope(environments, AuthSettingsWriteScope);
  const writable = environments.filter(({ environmentId }) => authorized.has(environmentId));
  const [chosen, setChosen] = useState<EnvironmentId | null>(null);
  const [error, setError] = useState<string | null>(null);
  const image = draft.kind === "upload" ? draft.image : null;
  const readingFile = useRef<AbortController | null>(null);
  const storedEnvironment = saved?.environmentId;
  const target =
    chosen !== null && authorized.has(chosen)
      ? chosen
      : storedEnvironment !== undefined && authorized.has(storedEnvironment)
        ? storedEnvironment
        : primary !== null && authorized.has(primary)
          ? primary
          : (writable[0]?.environmentId ?? null);

  const previewRef = (element: HTMLImageElement | null) => {
    if (element === null || image === null) return;
    const url = URL.createObjectURL(image);
    element.src = url;
    return () => URL.revokeObjectURL(url);
  };
  const fileInputRef = (element: HTMLInputElement | null) => {
    if (element === null) return;
    return () => {
      const current = readingFile.current;
      if (current === null) return;
      readingFile.current = null;
      current.abort();
      onReadingChange(false);
    };
  };

  const selectFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (file === undefined || target === null) return;
    const controller = new AbortController();
    readingFile.current?.abort();
    readingFile.current = controller;
    setError(null);
    onReadingChange(true);
    const buffer =
      file.size > THEME_WALLPAPER_MAX_BYTES
        ? Promise.reject(new Error(gt`Choose an image of 4 MB or less.`))
        : file.arrayBuffer();
    await buffer
      .then(async (raw) => {
        const bytes = new Uint8Array(raw);
        const image = await decodeThemeWallpaper(bytes);
        if (controller.signal.aborted) return;
        onChange({
          kind: "upload",
          wallpaper: { kind: "uploaded", environmentId: target, id: randomUUID() },
          bytes,
          image,
          name: file.name,
        });
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : gt`Could not read this image.`);
        }
      })
      .finally(() => {
        if (readingFile.current === controller) {
          readingFile.current = null;
          onReadingChange(false);
        }
      });
  };

  return (
    <fieldset className="space-y-2">
      <legend className="text-sm font-medium">
        <T>Chat wallpaper</T>
      </legend>
      {target === null ? (
        <p className="text-xs text-muted-foreground">
          <T>Connect to an environment with settings access to upload an image.</T>
        </p>
      ) : (
        <>
          {writable.length > 1 ? (
            <Select
              value={draft.kind === "upload" ? draft.wallpaper.environmentId : target}
              disabled={disabled || reading}
              onValueChange={(environmentId) => {
                if (environmentId === null) return;
                setChosen(environmentId);
                if (draft.kind === "upload") {
                  onChange({ ...draft, wallpaper: { ...draft.wallpaper, environmentId } });
                }
              }}
            >
              <SelectTrigger aria-label={gt`Wallpaper environment`} size="sm">
                <SelectValue>
                  {writable.find((option) => option.environmentId === target)?.label}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {writable.map((environment) => (
                  <SelectItem key={environment.environmentId} value={environment.environmentId}>
                    {environment.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          <Input
            accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
            aria-label={gt`Wallpaper image`}
            disabled={disabled || reading}
            nativeInput
            onChange={(event) => void selectFile(event)}
            ref={fileInputRef}
            size="sm"
            type="file"
          />
        </>
      )}
      {reading ? (
        <p className="text-xs text-muted-foreground" role="status">
          <T>Checking image…</T>
        </p>
      ) : null}
      {error ? (
        <p className="text-sm text-destructive" role="status">
          {error}
        </p>
      ) : null}
      {draft.kind === "upload" ? (
        <div className="space-y-1">
          <img
            alt={gt`Wallpaper preview`}
            className="h-20 w-full rounded-md object-cover"
            ref={previewRef}
          />
          <p className="truncate text-xs text-muted-foreground">{draft.name}</p>
        </div>
      ) : null}
      {saved !== null && draft.kind === "keep" ? (
        <p className="text-xs text-muted-foreground">
          <T>This theme has a saved wallpaper.</T>
        </p>
      ) : null}
      {draft.kind !== "keep" || saved !== null ? (
        <Button
          disabled={disabled || reading}
          onClick={() => {
            setError(null);
            onChange(draft.kind === "keep" ? { kind: "clear" } : { kind: "keep" });
          }}
          size="xs"
          variant="outline"
        >
          {draft.kind === "clear"
            ? gt`Keep wallpaper`
            : draft.kind === "upload"
              ? gt`Discard image`
              : gt`Remove wallpaper`}
        </Button>
      ) : null}
    </fieldset>
  );
}
