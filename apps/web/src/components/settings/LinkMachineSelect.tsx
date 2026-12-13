import {
  ANOTHER_ADDRESS,
  type LinkableMachine,
  type LinkPairing,
  linkDestination,
  linkPairingNotice,
} from "@cocode/client-runtime/link-request";
import { CloudOffIcon } from "lucide-react";
import { useId } from "react";

import { environmentCatalog } from "~/connection/catalog";
import { useAtomCommand } from "~/state/use-atom-command";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";

export function LinkAddressWarning({ address }: { readonly address: string }) {
  return (
    <Alert variant="warning">
      <AlertTitle>Check this address</AlertTitle>
      <AlertDescription>
        This app cannot confirm it is one of your machines. The pairing code you paste is sent
        there.
        <span className="block break-all">{linkDestination(address)}</span>
      </AlertDescription>
    </Alert>
  );
}

export function LinkPairingWait({
  machine,
  pairing,
  disabled,
  onUseCode,
}: {
  readonly machine: LinkableMachine;
  readonly pairing: Extract<LinkPairing, { kind: "checking" | "unavailable" }>;
  readonly disabled: boolean;
  readonly onUseCode?: () => void;
}) {
  const retryNow = useAtomCommand(environmentCatalog.retryNow);
  const setEnabled = useAtomCommand(environmentCatalog.setEnabled);
  const notice = linkPairingNotice(pairing, machine);
  const disabledTarget = pairing.kind === "unavailable" && pairing.reason === "disabled";
  const reconnect = () =>
    machine.saved?.enabled === false
      ? setEnabled({ environmentId: machine.environmentId, enabled: true })
      : retryNow(machine.environmentId);
  return (
    <div className="space-y-1.5">
      <Alert variant={pairing.kind === "unavailable" ? "warning" : "default"} role="status">
        {pairing.kind === "unavailable" ? <CloudOffIcon aria-hidden /> : null}
        <AlertTitle>{notice.title}</AlertTitle>
        {notice.detail === null ? null : <AlertDescription>{notice.detail}</AlertDescription>}
        {notice.reconnect ? (
          <AlertAction>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={disabled}
              onClick={() => void reconnect()}
            >
              {disabledTarget ? "Turn on" : "Reconnect"}
            </Button>
          </AlertAction>
        ) : null}
      </Alert>
      {onUseCode === undefined ? null : (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={disabled}
          onClick={onUseCode}
        >
          Use a pairing code instead
        </Button>
      )}
    </div>
  );
}

/** Whether a machine is linked already, or how this app knows it when not connected to it. */
export function LinkMachineBadge({ machine }: { readonly machine: LinkableMachine }) {
  if (machine.linked) {
    return (
      <Badge variant="success" size="sm">
        Linked
      </Badge>
    );
  }
  if (machine.connected) return null;
  return (
    <Badge variant="outline" size="sm">
      {machine.connectOnly ? "CoCode Connect" : "Not connected"}
    </Badge>
  );
}

function MachineName({ machine }: { readonly machine: LinkableMachine }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <EnvironmentMachineIcon kind={machine.machine} className="size-4 shrink-0 opacity-80" />
      <span className="min-w-0 truncate">{machine.label}</span>
    </span>
  );
}

/** The user's other machines, including those on their CoCode Connect account, then an address. */
export function LinkMachineSelect({
  machines,
  value,
  onChange,
  disabled,
}: {
  readonly machines: ReadonlyArray<LinkableMachine>;
  readonly value: string | null;
  readonly onChange: (value: string) => void;
  readonly disabled: boolean;
}) {
  const labelId = useId();
  return (
    <div className="space-y-1.5">
      <span id={labelId} className="block text-xs font-medium text-foreground">
        Machine
      </span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next !== null) onChange(next as string);
        }}
      >
        <SelectTrigger aria-labelledby={labelId}>
          <SelectValue>
            {(selected: string | null) => {
              if (selected === ANOTHER_ADDRESS) return "Another address…";
              const machine = machines.find((candidate) => candidate.environmentId === selected);
              return machine === undefined ? "Choose a machine" : <MachineName machine={machine} />;
            }}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {machines.map((machine) => (
            <SelectItem key={machine.environmentId} value={machine.environmentId} hideIndicator>
              <span className="flex min-w-0 items-center justify-between gap-3">
                <MachineName machine={machine} />
                <LinkMachineBadge machine={machine} />
              </span>
            </SelectItem>
          ))}
          <SelectItem value={ANOTHER_ADDRESS} hideIndicator>
            Another address…
          </SelectItem>
        </SelectPopup>
      </Select>
    </div>
  );
}
