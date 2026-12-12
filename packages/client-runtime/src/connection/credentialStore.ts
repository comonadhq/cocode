import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";

import {
  type ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
  removeCatalogValue,
  replaceCatalogValue,
} from "../platform/storageDocument.ts";
import type { ConnectionCredential } from "./catalog.ts";
import { credentialMissingError } from "./errors.ts";
import type { ConnectionAttemptError } from "./model.ts";

export class ConnectionCredentialStore extends Context.Service<
  ConnectionCredentialStore,
  {
    readonly get: (
      connectionId: string,
    ) => Effect.Effect<Option.Option<ConnectionCredential>, ConnectionAttemptError>;
    readonly put: (
      connectionId: string,
      credential: ConnectionCredential,
      expectedAccessToken?: string,
    ) => Effect.Effect<void, ConnectionAttemptError>;
    readonly remove: (connectionId: string) => Effect.Effect<void, ConnectionAttemptError>;
  }
>()("@cocode/client-runtime/connection/credentialStore/ConnectionCredentialStore") {}

export function make(catalog: {
  readonly read: Effect.Effect<ConnectionCatalogDocument, ConnectionAttemptError>;
  readonly update: (
    transform: (document: ConnectionCatalogDocument) => ConnectionCatalogDocument,
  ) => Effect.Effect<void, ConnectionAttemptError>;
}) {
  const lookup = (document: ConnectionCatalogDocument, id: string) =>
    document.credentials.find((entry) => entry.connectionId === id)?.credential;
  return ConnectionCredentialStore.of({
    get: Effect.fn("ConnectionCredentialStore.get")((connectionId) =>
      catalog.read.pipe(
        Effect.map((document) => Option.fromUndefinedOr(lookup(document, connectionId))),
      ),
    ),
    put: Effect.fn("ConnectionCredentialStore.put")(
      function* (connectionId, credential, expectedAccessToken) {
        let stale = false;
        yield* catalog.update((document) => {
          if (expectedAccessToken !== undefined) {
            const current = lookup(document, connectionId);
            if (
              current?._tag !== "DpopConnectionCredential" ||
              current.accessToken !== expectedAccessToken
            ) {
              stale = true;
              return document;
            }
          }
          return {
            ...document,
            credentials: replaceCatalogValue(document.credentials, (value) => value.connectionId, {
              connectionId,
              credential,
            }),
          };
        });
        if (stale) return yield* credentialMissingError(connectionId);
      },
    ),
    remove: Effect.fn("ConnectionCredentialStore.remove")((connectionId) =>
      catalog.update((document) => ({
        ...document,
        credentials: removeCatalogValue(
          document.credentials,
          (value) => value.connectionId,
          connectionId,
        ),
      })),
    ),
  });
}

/** A store that lives only as long as its layer, for tests and other throwaway runtimes. */
export const layerMemory = (initial: Iterable<readonly [string, ConnectionCredential]> = []) =>
  Layer.effect(
    ConnectionCredentialStore,
    Effect.gen(function* () {
      const stored = yield* Ref.make<ConnectionCatalogDocument>({
        ...EMPTY_CONNECTION_CATALOG_DOCUMENT,
        credentials: Array.from(initial, ([connectionId, credential]) => ({
          connectionId,
          credential,
        })),
      });
      return make({ read: Ref.get(stored), update: (transform) => Ref.update(stored, transform) });
    }),
  );
