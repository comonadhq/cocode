import {
  SharedContextFlow,
  SharedContextPage,
  SharedContextPanel,
  type ManagedRelaySession,
} from "@cocode/client-runtime/relay";
import type { EnvironmentId } from "@cocode/contracts";
import type { ProjectLink, ProviderRootGrant } from "@cocode/contracts/sharedContext";
import { FolderIcon } from "lucide-react";
import { type RefObject, useEffect, useState } from "react";

import { filesystemEnvironment } from "../../../state/filesystem";
import { useEnvironmentQuery } from "../../../state/query";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { ScrollArea } from "../../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import { SharedContextImportReview } from "../SharedContextEnvironmentControls";
import { StatusBadge } from "./SharedContextSections";

export interface Origin {
  readonly opener: HTMLElement | null;
  readonly section: HTMLElement | null;
}

export function returnFocus(origin: Origin | null) {
  const target = origin?.opener?.isConnected ? origin.opener : (origin?.section ?? null);
  if (target?.isConnected) target.focus({ preventScroll: true });
}

export function useReturnFocus(origin: RefObject<Origin | null>) {
  // oxlint-disable-next-line cocode/no-unreasoned-state-sync -- Moves DOM focus back to the opener after this dialog unmounts.
  useEffect(() => () => returnFocus(origin.current), [origin]);
}

interface FlowDialogProps {
  readonly step: SharedContextFlow.Step;
  readonly notice: SharedContextFlow.Notice | null;
  readonly pending: boolean;
  readonly origin: RefObject<Origin | null>;
  readonly session: ManagedRelaySession;
  readonly importContext: SharedContextPanel.PanelContext;
  readonly links: ReadonlyArray<ProjectLink>;
  readonly environments: ReadonlyArray<SharedContextFlow.EnvironmentAccess>;
  readonly onRun: (intent: SharedContextFlow.Intent) => void;
  readonly onSubmit: (values: Readonly<Record<string, string>>) => void;
  readonly onClose: () => void;
}

export function SharedContextFlowDialog(props: FlowDialogProps) {
  const { origin, onClose, step } = props;
  const [reviewing, setReviewing] = useState(false);
  const locked = props.pending || reviewing;
  useReturnFocus(origin);
  const onOpenChange = (open: boolean) => {
    if (!open && !locked) onClose();
  };
  if ((step.kind === "confirm" || step.kind === "review") && step.destructive)
    return (
      <AlertDialog open onOpenChange={onOpenChange}>
        <AlertDialogPopup finalFocus={false}>
          <DestructiveStep
            step={step}
            notice={props.notice}
            pending={props.pending}
            onRun={props.onRun}
          />
        </AlertDialogPopup>
      </AlertDialog>
    );
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogPopup finalFocus={false} showCloseButton={!locked}>
        <FlowStep {...props} locked={locked} onReviewing={setReviewing} />
      </DialogPopup>
    </Dialog>
  );
}

function DestructiveStep({
  step,
  notice,
  pending,
  onRun,
}: Pick<FlowDialogProps, "notice" | "pending" | "onRun"> & {
  readonly step: Extract<SharedContextFlow.Step, { readonly kind: "confirm" | "review" }>;
}) {
  const confirm = step.confirm;
  return (
    <>
      <AlertDialogHeader>
        <AlertDialogTitle>{step.title}</AlertDialogTitle>
        {step.kind === "confirm" ? (
          <AlertDialogDescription>{step.text}</AlertDialogDescription>
        ) : null}
      </AlertDialogHeader>
      {step.kind === "review" || notice !== null ? (
        <ScrollArea scrollFade>
          <div className="space-y-4 px-6 pb-4">
            {step.kind === "review" ? <PagedText key={step.text} text={step.text} /> : null}
            <NoticeLine notice={notice} />
          </div>
        </ScrollArea>
      ) : null}
      <AlertDialogFooter>
        <AlertDialogClose disabled={pending} render={<Button size="sm" variant="outline" />}>
          {SharedContextPage.LABELS.cancel}
        </AlertDialogClose>
        {confirm === null ? null : (
          <Button size="sm" variant="destructive" disabled={pending} onClick={() => onRun(confirm)}>
            {confirm.label}
          </Button>
        )}
      </AlertDialogFooter>
    </>
  );
}

interface StepProps extends FlowDialogProps {
  readonly locked: boolean;
  readonly onReviewing: (busy: boolean) => void;
}

function FlowStep(props: StepProps) {
  const { step } = props;
  switch (step.kind) {
    case "form":
      return (
        <FlowForm
          key={step.form.key ?? step.form.title}
          form={step.form}
          pages={step.pages}
          {...props}
        />
      );
    case "confirm":
    case "review":
      return (
        <>
          <DialogHeader>
            <DialogTitle>{step.title}</DialogTitle>
            {step.kind === "confirm" ? <DialogDescription>{step.text}</DialogDescription> : null}
          </DialogHeader>
          {step.kind === "review" || props.notice !== null ? (
            <DialogPanel>
              {step.kind === "review" ? <PagedText key={step.text} text={step.text} /> : null}
              {step.kind === "review" && step.lines.length > 0 ? (
                <BatchLines lines={step.lines} pending={props.pending} onRun={props.onRun} />
              ) : null}
              <NoticeLine notice={props.notice} />
            </DialogPanel>
          ) : null}
          <DialogFooter>
            <CancelButton
              pending={props.pending}
              label={
                step.confirm === null
                  ? SharedContextPage.LABELS.close
                  : SharedContextPage.LABELS.cancel
              }
            />
            {step.confirm === null ? null : (
              <Button
                size="sm"
                disabled={props.pending}
                onClick={() => {
                  if (step.confirm !== null) props.onRun(step.confirm);
                }}
              >
                {step.confirm.label}
              </Button>
            )}
          </DialogFooter>
        </>
      );
    case "scan":
      return <ScanStep root={step.root} {...props} />;
    default: {
      const unhandled: never = step;
      return unhandled;
    }
  }
}

function CancelButton({
  pending,
  label = SharedContextPage.LABELS.cancel,
}: {
  readonly pending: boolean;
  readonly label?: string;
}) {
  return (
    <DialogClose disabled={pending} render={<Button size="sm" variant="outline" />}>
      {label}
    </DialogClose>
  );
}

function NoticeLine({ notice }: { readonly notice: SharedContextFlow.Notice | null }) {
  if (notice === null) return null;
  return notice.tone === "error" ? (
    <p role="alert" className="text-sm text-destructive-foreground">
      {notice.text}
    </p>
  ) : (
    <p role="status" className="text-sm text-muted-foreground">
      {notice.text}
    </p>
  );
}

function FlowForm({
  form,
  pages,
  notice,
  pending,
  environments,
  onRun,
  onSubmit,
}: FlowDialogProps & {
  readonly form: SharedContextPanel.PanelForm;
  readonly pages: ReadonlyArray<SharedContextPanel.PanelAction>;
}) {
  const [values, setValues] = useState(() => SharedContextPanel.initialValues(form));
  const change = (name: string, value: string) =>
    setValues((current) => ({ ...current, [name]: value }));
  const environment = form.fields.some((field) => field.name === "environment")
    ? (values.environment ?? "")
    : null;
  return (
    <form
      className="contents"
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(values);
      }}
    >
      <DialogHeader>
        <DialogTitle>{form.title}</DialogTitle>
        <DialogDescription>{form.description}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <fieldset disabled={pending} className="min-w-0 space-y-4">
          {form.fields.map((field) => (
            <FormField
              key={field.name}
              field={field}
              value={values[field.name] ?? ""}
              onChange={(value) => change(field.name, value)}
              picker={
                field.name === "path" && environment !== null
                  ? SharedContextFlow.folderPicker(environments, environment)
                  : null
              }
            />
          ))}
        </fieldset>
        {pages.length === 0 ? null : (
          <div className="flex justify-end gap-1 pt-2">
            {pages.map((page) => (
              <Button
                key={page.label}
                size="xs"
                variant="ghost-muted"
                disabled={pending}
                onClick={() => onRun(page)}
              >
                {page.label}
              </Button>
            ))}
          </div>
        )}
        <NoticeLine notice={notice} />
      </DialogPanel>
      <DialogFooter>
        <CancelButton pending={pending} />
        <Button size="sm" type="submit" disabled={pending}>
          {form.submitLabel}
        </Button>
      </DialogFooter>
    </form>
  );
}

function FormField({
  field,
  value,
  picker,
  onChange,
}: {
  readonly field: SharedContextPanel.PanelField;
  readonly value: string;
  readonly picker: SharedContextFlow.FolderPicker | null;
  readonly onChange: (value: string) => void;
}) {
  const id = `shared-context-field-${field.name}`;
  const hint = picker?.kind === "typed" ? picker.reason : null;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{field.label}</Label>
      {field.kind === "choice" ? (
        <Select
          id={id}
          value={value === "" ? null : value}
          items={field.choices ?? []}
          onValueChange={(next) => onChange(next ?? "")}
        >
          <SelectTrigger aria-label={field.label}>
            <SelectValue />
          </SelectTrigger>
          <SelectPopup>
            {(field.choices ?? []).map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : field.kind === "multiline" ? (
        <Textarea
          id={id}
          value={value}
          required={field.required}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Input
          id={id}
          type={field.kind === "number" ? "number" : field.kind === "time" ? "time" : "text"}
          value={value}
          required={field.required}
          aria-describedby={hint === null ? undefined : `${id}-hint`}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
      {hint === null ? null : (
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
      {picker?.kind === "browse" ? (
        <FolderSuggestions
          environmentId={picker.environmentId}
          path={value}
          label={field.label}
          onChoose={onChange}
        />
      ) : null}
    </div>
  );
}

function FolderSuggestions({
  environmentId,
  path,
  label,
  onChoose,
}: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly label: string;
  readonly onChoose: (path: string) => void;
}) {
  const partialPath = path.trim() === "" ? "~/" : path.trim();
  const browse = useEnvironmentQuery(
    filesystemEnvironment.browse({ environmentId, input: { partialPath } }),
  );
  const entries = (browse.data?.entries ?? []).slice(0, 8);
  if (browse.error !== null) return <p className="text-xs text-muted-foreground">{browse.error}</p>;
  if (entries.length === 0) return null;
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-0.5 pt-1">
      {entries.map((entry) => (
        <Button
          key={entry.fullPath}
          size="xs"
          variant="ghost"
          className="justify-start"
          onClick={() => onChoose(entry.fullPath)}
        >
          <FolderIcon className="size-3.5" />
          <span className="truncate">{entry.fullPath}</span>
        </Button>
      ))}
    </div>
  );
}

function BatchLines({
  lines,
  pending,
  onRun,
}: {
  readonly lines: ReadonlyArray<SharedContextPanel.BatchLine>;
  readonly pending: boolean;
  readonly onRun: (intent: SharedContextFlow.Intent) => void;
}) {
  return (
    <ul className="mt-3 divide-y rounded-lg border">
      {lines.map((line) => (
        <li key={line.key} className="flex items-center gap-3 px-3 py-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
              <span>{line.title}</span>
              <StatusBadge status={line.status} />
            </p>
            <p className="text-xs text-muted-foreground">{line.detail}</p>
          </div>
          <Button
            size="xs"
            variant="ghost-muted"
            aria-label={line.open.name}
            disabled={pending}
            onClick={() => onRun(line.open.intent)}
          >
            {line.open.intent.label}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function PagedText({ text }: { readonly text: string }) {
  const [page, setPage] = useState(0);
  const pages = SharedContextPanel.reviewTextPages(text);
  return (
    <div className="space-y-2">
      <div className="whitespace-pre-wrap break-words rounded-lg border bg-muted/40 p-3 text-sm">
        {pages[page] ?? ""}
      </div>
      {pages.length > 1 ? (
        <div className="flex items-center gap-2">
          <Button
            size="xs"
            variant="outline"
            disabled={page === 0}
            onClick={() => setPage(page - 1)}
          >
            {SharedContextPage.LABELS.previous}
          </Button>
          <span className="text-xs text-muted-foreground">
            {SharedContextPage.LABELS.pageOf(page + 1, pages.length)}
          </span>
          <Button
            size="xs"
            variant="outline"
            disabled={page + 1 >= pages.length}
            onClick={() => setPage(page + 1)}
          >
            {SharedContextPage.LABELS.next}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function ScanStep({
  root,
  session,
  importContext,
  links,
  locked,
  onReviewing,
}: StepProps & { readonly root: ProviderRootGrant }) {
  const [message, setMessage] = useState("");
  return (
    <>
      <DialogHeader>
        <DialogTitle>{SharedContextPage.LABELS.importReview.title(root.originLabel)}</DialogTitle>
        <DialogDescription>{SharedContextPage.LABELS.importReview.detail}</DialogDescription>
      </DialogHeader>
      <DialogPanel>
        <SharedContextImportReview
          session={session}
          root={root}
          context={importContext}
          links={links}
          onMessage={setMessage}
          onBusy={onReviewing}
        />
        {message === "" ? null : (
          <p role="status" className="text-sm">
            {message}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <DialogClose disabled={locked} render={<Button size="sm" variant="outline" />}>
          {SharedContextPage.LABELS.close}
        </DialogClose>
      </DialogFooter>
    </>
  );
}
