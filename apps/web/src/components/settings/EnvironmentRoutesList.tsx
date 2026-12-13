import {
  DndContext,
  type DragEndEvent,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  canRemoveRoute,
  ConnectionOnboarding,
  type ConnectionRoute,
  connectionRouteAddress,
  connectionRouteId,
  connectionRouteLabel,
  connectionRoutes,
  isLearned,
  isPairedOverConnect,
  isRelayLearnedRoute,
  pendingRouteOrder,
} from "@cocode/client-runtime/connection";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@cocode/client-runtime/state/runtime";
import { GripVerticalIcon, PlusIcon, XIcon } from "lucide-react";
import { useGT } from "gt-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { environmentCatalog } from "~/connection/catalog";
import { pairRouteDirectly } from "~/connection/onboarding";
import { cn } from "~/lib/utils";
import type { EnvironmentPresentation } from "~/state/environments";
import { useManagedPolicy } from "~/state/managedPolicy";
import { useEnvironmentSessionState, usePreparedConnection } from "~/state/session";
import { useAtomCommand } from "~/state/use-atom-command";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { stackedThreadToast, toastManager } from "../ui/toast";

export function EnvironmentRoutesList({
  environment,
  onAddRoute,
}: {
  readonly environment: EnvironmentPresentation;
  readonly onAddRoute: () => void;
}) {
  const gt = useGT();
  const tailscaleHttpsLabel = gt("Tailscale HTTPS");
  const saved = connectionRoutes(environment.entry);
  const savedIds = saved.map((route) => connectionRouteId(route.target));
  const [pending, setPending] = useState<ReadonlyArray<string> | null>(null);
  const shownPending = pendingRouteOrder(pending, savedIds);
  // Dropped during render so a stale order never outlives the save it was for.
  if (pending !== null && shownPending === null) setPending(null);
  const order: Array<string> = shownPending === null ? savedIds : [...shownPending];
  const byId = new Map(saved.map((route) => [connectionRouteId(route.target), route]));
  const routes = order.flatMap((id) => byId.get(id) ?? []);

  const prepared = usePreparedConnection(environment.environmentId);
  const activeRouteId =
    prepared._tag === "Some" && environment.connection.phase === "connected"
      ? connectionRouteId(prepared.value.target)
      : null;
  const reorder = useAtomCommand(environmentCatalog.reorderRoutes, "Reorder routes");
  const removeRoute = useAtomCommand(environmentCatalog.removeRoute, "Remove route");
  const session = useEnvironmentSessionState(environment.environmentId);
  const policy = useManagedPolicy(environment.environmentId);
  const canPair =
    activeRouteId !== null &&
    prepared._tag === "Some" &&
    !session.hasError &&
    ConnectionOnboarding.directPairingAllowed(session.data, policy) &&
    ConnectionOnboarding.canPairDirectly(byId.get(activeRouteId), prepared.value);
  const pairDirectly = useAtomCommand(pairRouteDirectly, { reportFailure: false });
  const [pairingRouteId, setPairingRouteId] = useState<string | null>(null);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const pairRoute = async (routeId: string) => {
    setPairingRouteId(routeId);
    const result = await pairDirectly({ environmentId: environment.environmentId, routeId });
    setPairingRouteId(null);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    const error = squashAtomCommandFailure(result);
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt("Could not pair directly"),
        description: error instanceof Error ? error.message : undefined,
      }),
    );
  };

  const confirmRemove = async (route: ConnectionRoute, label: string) => {
    const address = connectionRouteAddress(route);
    const confirmed = await requestConfirmDialog(
      `Remove ${label} route?${address === null ? "" : `\n${address}`}`,
      { variant: "destructive" },
    );
    if (confirmed !== true) return;
    await removeRoute({
      environmentId: environment.environmentId,
      routeId: connectionRouteId(route.target),
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (event.over === null || event.active.id === event.over.id) return;
    const next = arrayMove(
      order,
      order.indexOf(String(event.active.id)),
      order.indexOf(String(event.over.id)),
    );
    setPending(next);
    void reorder({ environmentId: environment.environmentId, routeIds: next }).then((result) => {
      if (result._tag === "Failure") setPending(null);
    });
  };

  return (
    <div className="mt-2 border-t border-border/50 py-2">
      {routes.some(isPairedOverConnect) || (canPair && routes.some(isRelayLearnedRoute)) ? (
        <p className="pb-1 text-xs text-muted-foreground">
          {gt(
            "A direct pairing works without CoCode Connect. Revoke its separate session on the host under Sharing & access. Signing out or switching accounts removes the route from this device.",
          )}
        </p>
      ) : null}
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[restrictToVerticalAxis, restrictToParentElement]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={order} strategy={verticalListSortingStrategy}>
          <ol aria-label={`Routes to ${environment.label}, preferred first`}>
            {routes.map((route, index) => {
              const label = connectionRouteLabel(route, tailscaleHttpsLabel);
              return (
                <SortableRouteRow
                  key={connectionRouteId(route.target)}
                  route={route}
                  label={label}
                  position={index + 1}
                  inUse={connectionRouteId(route.target) === activeRouteId}
                  refused={environment.refusedRouteIds.includes(connectionRouteId(route.target))}
                  removable={canRemoveRoute(routes, route)}
                  onRemove={() => void confirmRemove(route, label)}
                  pairingRouteId={pairingRouteId}
                  onPair={canPair && isRelayLearnedRoute(route) ? pairRoute : undefined}
                />
              );
            })}
          </ol>
        </SortableContext>
      </DndContext>
      <div className="-ml-1.5 pt-1">
        <Button size="xs" variant="ghost-muted" onClick={onAddRoute}>
          <PlusIcon className="size-3" />
          Add route
        </Button>
      </div>
    </div>
  );
}

function SortableRouteRow({
  route,
  label,
  position,
  inUse,
  refused,
  removable,
  onRemove,
  pairingRouteId,
  onPair,
}: {
  readonly route: ConnectionRoute;
  readonly label: string;
  readonly position: number;
  readonly inUse: boolean;
  readonly refused: boolean;
  readonly removable: boolean;
  readonly onRemove: () => void;
  readonly pairingRouteId: string | null;
  readonly onPair: ((routeId: string) => Promise<void>) | undefined;
}) {
  const gt = useGT();
  const id = connectionRouteId(route.target);
  const address = connectionRouteAddress(route);
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex items-center gap-2 py-2",
        isDragging && "relative z-10 rounded-md bg-background shadow-md",
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          {label}
          {inUse ? (
            <span className="rounded-sm bg-success/12 px-1 text-2xs font-normal text-success-foreground">
              In use
            </span>
          ) : null}
          {refused ? (
            <span className="rounded-sm bg-destructive/8 px-1 text-2xs font-normal text-destructive-foreground">
              Sign-in refused
            </span>
          ) : null}
        </p>
        {address !== null ? (
          <p className="truncate text-2xs text-muted-foreground">
            {address}
            {isLearned(route) ? " · found automatically" : ""}
            {isPairedOverConnect(route) ? ` · ${gt("paired directly")}` : ""}
          </p>
        ) : null}
        {refused && address !== null ? (
          <p className="text-2xs text-muted-foreground">
            The host refused this device's sign-in. Pair this address again with Add route.
          </p>
        ) : null}
      </div>
      {onPair ? (
        <Button
          type="button"
          size="xs"
          variant="ghost-muted"
          disabled={pairingRouteId !== null}
          aria-busy={pairingRouteId === id}
          aria-label={`${gt("Pair directly")} · ${address ?? label}`}
          onClick={() => void onPair(id)}
        >
          {pairingRouteId === id ? gt("Pairing…") : gt("Pair directly")}
        </Button>
      ) : null}
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${label}, position ${position}`}
        className="flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring active:cursor-grabbing"
      >
        <GripVerticalIcon className="size-3.5" />
      </button>
      {removable ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-xs"
              aria-label={`Remove ${label} route`}
              onClick={onRemove}
            />
          }
          label={<>Remove route</>}
        >
          <XIcon className="size-3" />
        </SharedTooltipTrigger>
      ) : null}
    </li>
  );
}
