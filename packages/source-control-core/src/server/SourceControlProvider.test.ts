import { assert, it } from "@effect/vitest";

import {
  repositoryPathFromRemoteUrl,
  transportSafeSourceControlErrorValue,
} from "./SourceControlProvider.ts";

it("removes URL credentials, query parameters, and fragments from error transport values", () => {
  assert.strictEqual(
    transportSafeSourceControlErrorValue(
      "https://user:secret@example.test/org/repo/pull/42?token=secret#discussion",
    ),
    "https://example.test/org/repo/pull/42",
  );
});

it.each([
  ["git@github.com:CoCodeTools/cocode.git", "CoCodeTools/cocode"],
  ["git@github.com:/CoCodeTools/cocode.git", "CoCodeTools/cocode"],
  ["github.com:CoCodeTools/cocode.git", "CoCodeTools/cocode"],
  ["github.com:/CoCodeTools/cocode.git", "CoCodeTools/cocode"],
  ["gitlab.com:CoCodeTools/platform/cocode", "CoCodeTools/platform/cocode"],
  ["hg::user@host:Owner/Repo.git", null],
  ["https://github.com/CoCodeTools/cocode.git", "CoCodeTools/cocode"],
  ["https://github.com/CoCodeTools/cocode.git?view=compact", "CoCodeTools/cocode"],
  ["https://github.com/CoCodeTools/cocode.git#section", "CoCodeTools/cocode"],
  ["C:/repos/cocode", null],
  ["file:///tmp/CoCodeTools/cocode.git", null],
])("reads the repository path of %s", (remoteUrl, expected) => {
  assert.strictEqual(repositoryPathFromRemoteUrl(remoteUrl), expected);
});
