import { createThreadAttachmentAtoms } from "@cocode/client-runtime/state/threadAttachments";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentThreadShells } from "./threads";

export const threadAttachments = createThreadAttachmentAtoms(
  connectionAtomRuntime,
  environmentThreadShells.environmentThreadsAtom,
);
