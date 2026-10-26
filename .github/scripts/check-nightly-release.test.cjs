const assert = require("node:assert/strict");
const test = require("node:test");
const { assertCommitOnDefaultBranch, assertReleaseSource } = require("./check-nightly-release.cjs");

function releaseSourceFixture({
  comparisonStatus = "ahead",
  eventName = "workflow_dispatch",
  ref = "refs/heads/main",
  sha = "candidate",
} = {}) {
  const calls = [];
  return {
    calls,
    options: {
      context: {
        eventName,
        payload: { repository: { default_branch: "main" } },
        ref,
        repo: { owner: "example", repo: "app" },
        sha,
      },
      github: {
        rest: {
          repos: {
            async compareCommitsWithBasehead(params) {
              calls.push(params);
              return { data: { status: comparisonStatus } };
            },
          },
        },
      },
    },
  };
}

test("rejects a manual release from a feature branch", async () => {
  const { options, calls } = releaseSourceFixture({ ref: "refs/heads/feature" });
  await assert.rejects(assertReleaseSource(options), /Releases must be dispatched from main/);
  assert.equal(calls.length, 0);
});

test("allows a manual release from main when the commit is on main", async () => {
  const { options, calls } = releaseSourceFixture();
  await assertReleaseSource(options);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].basehead, "candidate...main");
});

for (const comparisonStatus of ["behind", "diverged"]) {
  test(`rejects a release commit that is ${comparisonStatus} from main`, async () => {
    const { options } = releaseSourceFixture({ comparisonStatus, eventName: "push" });
    await assert.rejects(
      assertCommitOnDefaultBranch({ ...options, sha: "release-commit" }),
      new RegExp(`not contained in main \\(${comparisonStatus}\\)`),
    );
  });
}
