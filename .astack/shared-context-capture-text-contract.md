# Capture text contract

[criterion:CAPTURE-NO-ENCODED-FILES] Committed, native, interrupted and notification text loses each encoded file that `maskCapturedText` recognizes, for a body of any size, before the pending table or the upload queue stores it. Text that the rule does not match stays the same. ADR 0026 D1 gives the rule, and its criterion adds the import path.

[criterion:IMPORT-RANGE-MASKED] The queued text of an imported line range hides each credential and each encoded file that the preview of the complete file hides, also when the range starts or ends inside one. Other lines stay the same.
