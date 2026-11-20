export type ComposerAttachmentUploadState =
  | { readonly status: "uploading"; readonly progress: number; readonly retrying?: true }
  | { readonly status: "ready" }
  | { readonly status: "failed"; readonly reason: string };
