import { requestThreadMessageJump } from "@cocode/client-runtime/thread-message-jump";
import { attachmentRecordJumpId } from "@cocode/client-runtime/state/threadAttachmentTiles";
import { scopedThreadKey } from "../../lib/scopedEntities";
import * as Dialog from "../../components/ui/Dialog";
import { RegistryContext, useAtomSubscribe, useAtomValue } from "@effect/atom-react";
import { subagentThreadTarget } from "@cocode/client-runtime/state/thread-subagents";
import {
  deletedAttachmentsAtom,
  loadedThreadAttachments,
} from "@cocode/client-runtime/state/threadAttachments";
import type { ScopedThreadRef } from "@cocode/contracts/environment";
import { StackActions, useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import { use, useDeferredValue, useState } from "react";
import { View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { SheetPane } from "../../components/ui/SheetPane";
import { useLinkedThreadReach } from "../../state/linkedThread";
import { useEnvironmentQuery } from "../../state/query";
import { threadAttachments } from "../../state/threadAttachments";
import { foregroundReturnsAtom } from "../../state/threads";
import {
  useAddDrawingToThreadChat,
  useAddFilesToThreadChat,
  useDeleteThreadAttachments,
  useThreadAttachmentAccess,
} from "../../state/use-thread-attachment-actions";
import { InspectorSheetContext } from "../layout/workspace-inspector-sheet";
import { EVERYTHING, ThreadAttachmentsPane } from "./ThreadAttachmentsPane";
import { useOpenThreadFromPane } from "./useOpenThreadFromPane";

export function ThreadAttachmentsSheet(
  props: StaticScreenProps<ScopedThreadRef & { readonly initialMode?: "browse" | "pick" }> & {
    readonly presentation?: "sheet" | "inspector";
  },
) {
  const { initialMode, ...target } = props.route.params;
  const { environmentId, threadId } = target;
  const isInspector = props.presentation === "inspector";
  const navigation = useNavigation();
  const registry = use(RegistryContext);
  const gt = useGT();
  const closeInspectorSheet = use(InspectorSheetContext);
  const openThread = useOpenThreadFromPane(target, { isInspector, openedFrom: "attachments" });
  const access = useThreadAttachmentAccess(target);
  const addToChat = useAddFilesToThreadChat(target);
  const addDrawing = useAddDrawingToThreadChat(target);
  const deleteEntries = useDeleteThreadAttachments(target);
  const [asked, setAsked] = useState(() => ({
    filter: EVERYTHING,
    atMs: Date.now(),
    isAnswered: false,
  }));
  const { filter } = asked;
  const search = useDeferredValue(filter.query).trim();
  const request = {
    environmentId,
    input: {
      threadId,
      scope: filter.scope,
      ...(filter.maker ? { maker: filter.maker } : {}),
      ...(search ? { query: search } : {}),
      ...(filter.kind === null ? {} : { kind: filter.kind }),
      ...(filter.makerThreadId === null ? {} : { makerThreadId: filter.makerThreadId }),
    },
  };
  const query = useEnvironmentQuery(access.isSupported ? threadAttachments.pages(request) : null);
  useAtomSubscribe(foregroundReturnsAtom, query.refresh);
  const answeredAtMs = query.successResult?.timestamp;
  if (!asked.isAnswered && answeredAtMs !== undefined && answeredAtMs >= asked.atMs) {
    setAsked({ ...asked, isAnswered: true });
  }
  const deleted = useAtomValue(deletedAttachmentsAtom(environmentId));
  const list = query.data === null ? null : loadedThreadAttachments(query.data, deleted);
  const tasks = (list?.remoteTasks ?? []).map((task) => ({
    childThreadId: null,
    remoteChild: {
      environmentId: task.environmentId,
      threadId: task.threadId,
      label: task.environmentLabel,
    },
  }));
  const reach = useLinkedThreadReach(environmentId, tasks);

  const showThread = (owner: ScopedThreadRef["threadId"]) => {
    if (owner !== threadId) openThread({ environmentId, threadId: owner });
    else if (closeInspectorSheet !== null) closeInspectorSheet();
    else if (!isInspector) navigation.goBack();
  };
  const pane = (
    <ThreadAttachmentsPane
      target={target}
      initialMode={initialMode}
      access={access}
      list={list}
      hasFailed={query.error !== null}
      isAnswered={asked.isAnswered || !query.isPending}
      onRefresh={query.refresh}
      onLoadMore={() => threadAttachments.loadMore(registry, request)}
      filter={filter}
      onFilterChange={(next) => setAsked({ filter: next, atMs: Date.now(), isAnswered: false })}
      addToChat={addToChat}
      addDrawing={addDrawing}
      deleteEntries={deleteEntries}
      onSent={() => showThread(threadId)}
      onOpenThread={showThread}
      onShowInChat={(entry) => {
        if (list?.threads.some((thread) => thread.threadId === entry.threadId && thread.deleted)) {
          return Dialog.alert(gt`This thread is no longer available`);
        }
        requestThreadMessageJump(
          scopedThreadKey(environmentId, entry.threadId),
          attachmentRecordJumpId(entry.record),
        );
        showThread(entry.threadId);
      }}
      onOpenRemoteTask={(task) => {
        const child = tasks.find(({ remoteChild }) => remoteChild.threadId === task.threadId);
        const thread =
          child && subagentThreadTarget(child, environmentId, reach.ownConnection, reach.isLinked);
        if (thread) openThread(thread);
      }}
      onOpenFile={(params) => {
        if (closeInspectorSheet !== null) {
          closeInspectorSheet(() => navigation.navigate("ThreadAttachment", params));
        } else if (isInspector) navigation.navigate("ThreadAttachment", params);
        else navigation.dispatch(StackActions.replace("ThreadAttachment", params));
      }}
      renderHeader={({ onCancelSelection, subtitle, ...header }) =>
        isInspector ? (
          <AppBar
            {...header}
            subtitle={subtitle ?? null}
            {...(onCancelSelection ? { onClose: onCancelSelection, iosCloseText: gt`Cancel` } : {})}
          />
        ) : (
          <SheetHeader
            {...header}
            {...(subtitle === undefined ? {} : { subtitle })}
            {...(onCancelSelection
              ? { onCancel: onCancelSelection, iosDismissText: gt`Cancel` }
              : { onClose: () => navigation.goBack() })}
          />
        )
      }
    />
  );
  return isInspector ? (
    <SheetPane surface="screen">{pane}</SheetPane>
  ) : (
    <View collapsable={false} className="flex-1 bg-sheet">
      {pane}
    </View>
  );
}
