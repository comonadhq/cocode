import type { ProviderDriverKind, ProviderInstanceId } from "@cocode/contracts/providerInstance";
import type { ServerProvider } from "@cocode/contracts/server";
import type * as Stream from "effect/Stream";
import type { ManagedServerProvider } from "@cocode/provider-core/server/snapshot";

export type ProviderSnapshotSource = {
  readonly instanceId: ProviderInstanceId;
  readonly driverKind: ProviderDriverKind;
  readonly getSnapshot: ManagedServerProvider["getSnapshot"];
  readonly refresh: ManagedServerProvider["refresh"];
  readonly streamChanges: Stream.Stream<ServerProvider>;
};
