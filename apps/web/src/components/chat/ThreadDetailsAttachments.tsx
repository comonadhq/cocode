import { useAtomValue } from "@effect/atom-react";
import { scopeThreadRef } from "@cocode/client-runtime/environment";
import type { ThreadAttachmentPages } from "@cocode/client-runtime/state/threadAttachments";
import type { EnvironmentId, ThreadId } from "@cocode/contracts/baseSchemas";
import type { ServerConfig } from "@cocode/contracts/server";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { ChevronRightIcon, PaperclipIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useRightPanelStore } from "~/rightPanelStore";
import { useEnvironmentQuerySelector } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { threadAttachments } from "~/state/threadAttachments";

import { ThreadDetailsControl } from "./ThreadDetailsControl";
import {
  THREAD_DETAILS_PANEL_CHEVRON_CLASS,
  THREAD_DETAILS_PANEL_ICON_CLASS,
  THREAD_DETAILS_PANEL_LABEL_CLASS,
} from "./threadDetailsPanelStyles";
import { ThreadDetailsSection } from "./ThreadDetailsSection";

const listsAttachments = (config: ServerConfig | null) =>
  config?.environment.capabilities.threadAttachments === true;
const countOf = (result: AsyncResult.AsyncResult<ThreadAttachmentPages, unknown>) =>
  Option.match(AsyncResult.value(result), { onNone: () => 0, onSome: ([first]) => first.total });

export function ThreadDetailsAttachments(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}) {
  const { environmentId, threadId } = props;
  const gt = useGT();
  const supported = useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    listsAttachments,
  );
  const count = useEnvironmentQuerySelector(
    supported
      ? threadAttachments.pages({ environmentId, input: { threadId, scope: "tree", limit: 1 } })
      : null,
    countOf,
  );
  if (count === 0) return null;
  return (
    <ThreadDetailsSection
      headingId="thread-details-attachments-heading"
      title={gt`Attachments`}
      showHeading={false}
      separated={false}
    >
      <div>
        <ThreadDetailsControl
          size="xs"
          variant="ghost"
          onClick={() =>
            useRightPanelStore
              .getState()
              .open(scopeThreadRef(environmentId, threadId), "attachments")
          }
        >
          <PaperclipIcon aria-hidden className={THREAD_DETAILS_PANEL_ICON_CLASS} />
          <span className={cn("min-w-0 flex-1", THREAD_DETAILS_PANEL_LABEL_CLASS)}>
            <T>Attachments</T>
          </span>
          <span className="tabular-nums">{count}</span>
          <ChevronRightIcon aria-hidden className={THREAD_DETAILS_PANEL_CHEVRON_CLASS} />
        </ThreadDetailsControl>
      </div>
    </ThreadDetailsSection>
  );
}
