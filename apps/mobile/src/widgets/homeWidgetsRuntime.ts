import { runAtomCommand } from "@cocode/client-runtime/state/runtime";
import type { EnvironmentId } from "@cocode/contracts/baseSchemas";
import * as Cause from "effect/Cause";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { File, Paths } from "expo-file-system";

import {
  readHomeWidgetEdits,
  removeHomeWidgetEdits,
  setHomeWidgetSnapshot,
} from "../../modules/cocode-home-widgets";
import type { MessageResolver } from "../i18n/messages";
import { writeFileAtomically } from "../lib/atomic-file";
import { appAtomRegistry } from "../state/atom-registry";
import { environmentPresentations } from "../state/presentation";
import { serverEnvironment } from "../state/server";
import {
  HomeWidgetCache,
  HomeWidgetEdits,
  homeWidgetPayloadWidgets,
  homeWidgetText,
  mergeHomeWidgetCache,
  unsyncedHomeWidgetEdits,
  type EnvironmentHomeWidgets,
} from "./homeWidgets";
import type { createWidgetTheme } from "./widgetTheme";

const CACHE_FILE = "home-widgets.json";
const decodeCache = Schema.decodeUnknownOption(Schema.fromJsonString(HomeWidgetCache));
const encodeCache = Schema.encodeSync(Schema.fromJsonString(HomeWidgetCache));

/** Every catalog environment, with its live widgets once a connected one has answered. */
export interface HomeWidgetSources {
  readonly catalog: ReadonlySet<EnvironmentId>;
  readonly environments: ReadonlyArray<EnvironmentHomeWidgets>;
}

/** A server older than Home Screen widgets rejects the method with this defect (effect RpcServer). */
export function isUnsupportedServer(cause: Cause.Cause<unknown>): boolean {
  return cause.reasons.some((reason) => {
    if (!Cause.isDieReason(reason)) return false;
    const defect = reason.defect;
    const message = Predicate.hasProperty(defect, "message") ? defect.message : defect;
    return typeof message === "string" && message.startsWith("Unknown request tag");
  });
}

export const homeWidgetSourcesAtom = Atom.make((get): HomeWidgetSources => {
  const catalog = new Set<EnvironmentId>();
  const environments: EnvironmentHomeWidgets[] = [];
  for (const [environmentId, presentation] of get(environmentPresentations.presentationsAtom)) {
    catalog.add(environmentId);
    if (presentation.connection.phase !== "connected") continue;
    const result = get(serverEnvironment.homeWidgetsLive({ environmentId, input: {} }));
    const widgets = AsyncResult.isSuccess(result)
      ? result.value.widgets
      : // Only a server without the method (an unknown-tag defect) means it has no widgets;
        // a dropped connection or a typed error keeps the cached list.
        AsyncResult.isFailure(result) && isUnsupportedServer(result.cause)
        ? []
        : null;
    environments.push({ environmentId, label: presentation.entry.target.label, widgets });
  }
  return { catalog, environments };
}).pipe(
  Atom.withEquality(
    (a: HomeWidgetSources, b: HomeWidgetSources) =>
      a.catalog.size === b.catalog.size &&
      [...a.catalog].every((id) => b.catalog.has(id)) &&
      JSON.stringify(a.environments) === JSON.stringify(b.environments),
  ),
  Atom.withLabel("mobile:home-widget-sources"),
);

let cache: HomeWidgetCache | undefined;
let lastCacheJson: string | undefined;
let cacheWrite = Promise.resolve();

function cacheFile(): File {
  return new File(Paths.cache, CACHE_FILE);
}

function loadCache(): HomeWidgetCache {
  if (cache !== undefined) return cache;
  let raw: string | undefined;
  try {
    const file = cacheFile();
    raw = file.exists ? file.textSync() : undefined;
  } catch {
    raw = undefined;
  }
  const decoded = raw === undefined ? undefined : decodeCache(raw);
  cache = decoded?._tag === "Some" ? decoded.value : {};
  lastCacheJson = raw;
  return cache;
}

/** Environments whose live list loaded, so a widget missing from it was really deleted. */
let liveEnvironments: ReadonlySet<string> = new Set();

export function publishHomeWidgets(
  sources: HomeWidgetSources,
  theme: ReturnType<typeof createWidgetTheme>,
  resolve: MessageResolver,
): void {
  cache = mergeHomeWidgetCache(loadCache(), sources.catalog, sources.environments);
  liveEnvironments = new Set(
    sources.environments.flatMap(({ environmentId, widgets }) =>
      widgets === null ? [] : [environmentId],
    ),
  );
  const cacheJson = encodeCache(cache);
  if (cacheJson !== lastCacheJson) {
    lastCacheJson = cacheJson;
    // Writes run in order; a failed one clears the marker so the next publish retries it.
    cacheWrite = cacheWrite
      .then(() => writeFileAtomically(cacheFile(), cacheJson))
      .catch(() => {
        if (lastCacheJson === cacheJson) lastCacheJson = undefined;
      });
  }
  const payload = {
    theme,
    text: homeWidgetText(resolve),
    widgets: homeWidgetPayloadWidgets(cache),
  };
  setHomeWidgetSnapshot(JSON.stringify(payload));
  void syncHomeWidgetEdits();
}

const decodeEdits = Schema.decodeUnknownOption(Schema.fromJsonString(HomeWidgetEdits));
let syncing = false;
let syncAgain = false;
/**
 * Per key, the oldest widget version that shows its last send, as the server returned it. `null`
 * after a failed send, which may still have landed at a version we never learned; the resend
 * reports one, since the server counts every tap whose element still matches.
 */
const confirmFrom = new Map<string, string | null>();

/**
 * Sends the phone's toggles and counters to their servers, which skip taps on elements an agent
 * has since moved or renamed.
 */
export async function syncHomeWidgetEdits(): Promise<void> {
  if (syncing) {
    syncAgain = true;
    return;
  }
  syncing = true;
  try {
    do {
      syncAgain = false;
      await syncHomeWidgetEditsOnce();
    } while (syncAgain);
  } finally {
    syncing = false;
  }
}

async function syncHomeWidgetEditsOnce(): Promise<void> {
  // Until the first publication the cache may not have loaded, so widgets cannot be resolved.
  if (cache === undefined) return;
  let raw: string;
  try {
    raw = readHomeWidgetEdits();
  } catch {
    return;
  }
  const edits = decodeEdits(raw);
  if (edits._tag === "None") return;
  const entries = new Map(homeWidgetPayloadWidgets(cache).map((entry) => [entry.key, entry]));
  const live = liveEnvironments;
  const done = new Map<string, number>();
  for (const [key, edit] of Object.entries(edits.value)) {
    const entry = entries.get(key);
    if (entry === undefined) {
      // Widget ids have no slash, so the rest of the key is the environment id.
      if (live.has(key.slice(0, key.lastIndexOf("/")))) done.set(key, edit.rev);
      continue;
    }
    const from = confirmFrom.get(key);
    const caughtUp = from === undefined || (from !== null && entry.updatedAt >= from);
    if (caughtUp) confirmFrom.delete(key);
    const fresh = caughtUp && entry.environmentId !== undefined && live.has(entry.environmentId);
    const unsynced = unsyncedHomeWidgetEdits(entry.elements, edit, fresh);
    if (unsynced.items.length === 0 && unsynced.counters.length === 0) {
      if (fresh) done.set(key, edit.rev);
      continue;
    }
    if (entry.widgetId === undefined || entry.environmentId === undefined) continue;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.applyHomeWidgetEdits,
      { environmentId: entry.environmentId, input: { id: entry.widgetId, ...unsynced } },
      { label: serverEnvironment.applyHomeWidgetEdits.label, reportFailure: false },
    );
    if (outcome._tag === "Failure") confirmFrom.set(key, null);
    else if (outcome.value.updatedAt !== undefined) confirmFrom.set(key, outcome.value.updatedAt);
    else confirmFrom.delete(key);
  }
  if (done.size > 0) removeHomeWidgetEdits([...done.keys()], [...done.values()]);
}
