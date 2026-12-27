export const HOST_CONTEXT_CHANGED_METHOD = "ui/notifications/host-context-changed";
export const OPEN_LINK_METHOD = "ui/open-link";
export const SIZE_CHANGED_METHOD = "ui/notifications/size-changed";
// Custom bridge forwards app shortcuts because focused frames otherwise capture them.
export const SHORTCUTS_METHOD = "cocode/notifications/shortcuts";
export const KEY_DOWN_METHOD = "cocode/notifications/keydown";
export const OPEN_IMAGE_METHOD = "cocode/notifications/open-image";

export const THEME_FRAGMENT_KEY = "cocode-theme";

export const CONTAIN_SCROLL_FRAGMENT_KEY = "cocode-contain-scroll";

export const INERT_LINKS_FRAGMENT_KEY = "cocode-inert-links";

export const FILE_PREVIEW_SCROLL_METHOD = "cocode/notifications/file-preview-scroll";
export const FILE_PREVIEW_RESTORE_SCROLL_METHOD = "cocode/file-preview/restore-scroll";
export const FILE_PREVIEW_SCROLL_RESTORED_METHOD =
  "cocode/notifications/file-preview-scroll-restored";
export const SELECTION_METHOD = "cocode/notifications/selection";
