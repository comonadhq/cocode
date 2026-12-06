import {
  AuthSettingsWriteScope,
  ENVIRONMENT_NAME_MAX_LENGTH,
  type EnvironmentId,
  type ServerConfig,
} from "@cocode/contracts";
import { useRef, useState } from "react";

import { useUpdateEnvironmentSettings } from "~/hooks/useSettings";
import { useEnvironmentScope } from "~/state/session";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

interface RenameEnvironmentTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly serverConfig: Pick<ServerConfig, "environment"> | null;
}

function RenameEnvironmentForm({
  target,
  onSaveStart,
}: {
  readonly target: RenameEnvironmentTarget;
  readonly onSaveStart: () => () => void;
}) {
  const { environmentId, serverConfig } = target;
  const canWriteSettings = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const blocked =
    serverConfig === null
      ? "Connect to this environment to rename it."
      : serverConfig.environment.capabilities.environmentName !== true
        ? "Update CoCode on this environment to rename it."
        : !canWriteSettings
          ? "Your session on this environment cannot change its settings."
          : null;
  const [draft, setDraft] = useState<string | null>(null);
  const name = draft ?? target.label;
  const [saving, setSaving] = useState(false);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const trimmed = name.trim();
  const canSave =
    !saving &&
    blocked === null &&
    trimmed !== target.label &&
    trimmed.length <= ENVIRONMENT_NAME_MAX_LENGTH;

  const save = async () => {
    if (!canSave) return;
    const onDone = onSaveStart();
    setSaving(true);
    const saved = await new Promise<boolean>((resolve) =>
      updateSettings(
        { environmentName: trimmed },
        { onSaved: () => resolve(true), onFailed: () => resolve(false) },
      ),
    );
    setSaving(false);
    if (saved) onDone();
  };

  return (
    <form
      className="flex min-h-0 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <DialogHeader>
        <DialogTitle>Rename environment</DialogTitle>
      </DialogHeader>
      <DialogPanel>
        <div className="grid gap-1.5">
          <Label htmlFor="environment-label">Name</Label>
          <Input
            id="environment-label"
            value={name}
            onChange={(event) =>
              setDraft(event.target.value === target.label ? null : event.target.value)
            }
            placeholder="Machine name"
            maxLength={ENVIRONMENT_NAME_MAX_LENGTH}
            disabled={saving || blocked !== null}
            autoFocus
          />
          {blocked !== null ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}
        </div>
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
        <Button type="submit" disabled={!canSave}>
          {saving ? "Saving…" : "Save"}
        </Button>
      </DialogFooter>
    </form>
  );
}

export function RenameEnvironmentDialog({
  open,
  onOpenChange,
  target,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly target: RenameEnvironmentTarget;
}) {
  const openingRef = useRef(0);
  const handleOpenChange = (nextOpen: boolean) => {
    openingRef.current += 1;
    onOpenChange(nextOpen);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogPopup className="max-w-md">
        <RenameEnvironmentForm
          target={target}
          onSaveStart={() => {
            const opening = openingRef.current;
            return () => {
              if (openingRef.current === opening) handleOpenChange(false);
            };
          }}
        />
      </DialogPopup>
    </Dialog>
  );
}
