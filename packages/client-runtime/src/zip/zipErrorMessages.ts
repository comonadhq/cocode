import type { ZipErrorCode } from "./zipError.ts";

/** User-facing text for each `ZipError` code. Keep it out of worker imports. */
export const ZIP_ERROR_MESSAGES: Record<ZipErrorCode, string> = {
  "file-too-large": "Preview limited to files under 50 MB.",
  "archive-too-many-entries": "This archive contains more than 2,048 entries.",
  "archive-path-too-long": "An archive path is too long to preview.",
  "archive-expanded-too-large":
    "The expanded archive exceeds the preview size or compression ratio limit.",
  "password-required": "This file requires a password.",
  "password-incorrect": "Incorrect password. Try again.",
  "encryption-unsupported": "This file uses encryption that the preview cannot open.",
  "zip-unreadable": "This is not a readable ZIP archive.",
  "zip64-unsupported": "Unsupported ZIP64 directory.",
  "zip64-damaged": "This ZIP64 directory is too large or damaged.",
  "zip-directory-damaged": "This ZIP directory is damaged.",
};
