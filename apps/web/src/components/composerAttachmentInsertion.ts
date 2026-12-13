import type { Editor, EditorEvents } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import {
  flatToMarkdown,
  flatToPm,
  markdownToFlat,
  pmToFlat,
  serializeEditorDoc,
} from "../composer-rich-text-doc";
import {
  type ComposerContextReference,
  formatInlineContextReference,
  inlineContextReferenceReplacement,
} from "../lib/composerContextReferences";
import { markAsClipboardEdit } from "../composer-undo-grouping";

const completedInsertions = new WeakMap<
  Transaction,
  {
    readonly order: number;
    readonly from: number;
    readonly replacedEnd: number;
    readonly insertedEnd: number;
  }
>();
let nextInsertionOrder = 0;

export function captureComposerAttachmentInsertion(editor: Editor) {
  const order = nextInsertionOrder++;
  let { from, to } = editor.state.selection;
  let lost = false;
  let active = true;
  const track = ({ transaction, appendedTransactions }: EditorEvents["transaction"]) => {
    // Keep the attachment before text typed at the paste point while its image is preparing.
    for (const tr of [transaction, ...appendedTransactions]) {
      const insertion = completedInsertions.get(tr);
      const followsEarlier = insertion !== undefined && insertion.order < order;
      if (insertion !== undefined && from === insertion.from && to <= insertion.replacedEnd) {
        from = to = followsEarlier ? insertion.insertedEnd : insertion.from;
        continue;
      }
      const start = tr.mapping.mapResult(from, followsEarlier ? 1 : -1);
      const end = tr.mapping.mapResult(to, followsEarlier ? 1 : -1);
      // A replacement spanning the paste point (such as a controlled setContent) leaves no
      // position to keep, so the caller falls back to the current caret.
      lost ||= start.deletedAcross || end.deletedAcross;
      from = start.pos;
      to = start.deletedAfter || end.deletedBefore ? from : end.pos;
    }
  };
  editor.on("transaction", track);
  const dispose = () => {
    if (!active) return;
    active = false;
    editor.off("transaction", track);
  };
  return {
    insert: (references: ReadonlyArray<ComposerContextReference>): boolean => {
      if (!active) return false;
      dispose();
      if (lost || editor.isDestroyed || references.length === 0) return false;
      const nodeType = editor.schema.nodes["composer-context-reference"];
      if (!nodeType) return false;
      const map = serializeEditorDoc(editor.state.doc);
      const edit = inlineContextReferenceReplacement(
        map.value,
        {
          start: flatToMarkdown(map, pmToFlat(map, from)),
          end: flatToMarkdown(map, pmToFlat(map, to)),
        },
        references,
      );
      const { parent } = editor.state.doc.resolve(from);
      const acceptsReference =
        !parent.isTextblock || parent.type.contentMatch.matchType(nodeType) !== null;
      const content = acceptsReference
        ? references.flatMap((reference) => [
            nodeType.create({ ...reference, source: formatInlineContextReference(reference) }),
            editor.schema.text(" "),
          ])
        : [editor.schema.text(edit.text)];
      if (parent.isTextblock && acceptsReference && edit.text.startsWith(" "))
        content.unshift(editor.schema.text(" "));
      const replacedEnd = flatToPm(map, markdownToFlat(map, edit.end));
      const tr = editor.state.tr;
      if (parent.isTextblock && acceptsReference && edit.text.startsWith("\n")) tr.split(from);
      tr.replaceWith(tr.mapping.map(from), tr.mapping.map(replacedEnd), content);
      completedInsertions.set(tr, {
        order,
        from,
        replacedEnd,
        insertedEnd: tr.mapping.map(replacedEnd, 1),
      });
      editor.view.dispatch(markAsClipboardEdit(tr, "paste"));
      return true;
    },
    dispose,
  };
}

export type ComposerAttachmentInsertion = ReturnType<typeof captureComposerAttachmentInsertion>;
