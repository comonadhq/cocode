# CoCode Brand Wordmark Fix and v0.1.17 Sync Parity Audit

Every client wordmark, standalone route header, Android activity drawable, DMG installer background, and mobile showcase asset uses the CoCode brand mark, and `cocode-rename-check` rejects the upstream wordmark SVG geometry. [criterion:BRAND-WORDMARK]

Missed `v0.1.17` upstream changes are restored without altering the native iOS Expo fingerprint: the `@react-native/normalize-colors` Hermes patch, iOS `KeyboardSheetBody`, the desktop migration progress bar in `apps/web/index.html`, Web Boring Sidebar project folders (`groupSidebarThreadsByProject`), and server/shared intake (`dispatchCommand` disk-file check for `queued-run.edit`), checkpoint, markdown, JSON, timeline, and webhook schema fixes. [criterion:SYNC-PARITY]
