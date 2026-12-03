# GitHub issue tracker

This repo keeps tickets, specifications, and decision maps in GitHub Issues.
Use `gh` with `--repo comonadhq/cocode` for tracker operations.
Keep temporary drafts outside the worktree, as `AGENTS.md` requires.

## Ticket operations

Search for an existing issue before creating one.
Use the headings and review rules from `astack:write-ticket`.
Apply any matching Markdown issue template from `.github/ISSUE_TEMPLATE/`.

In command examples, replace uppercase placeholders with real values.
Write multiline bodies to temporary files.

| Operation    | Command                                                                                                    |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| Search       | `gh issue list --repo comonadhq/cocode --state all --search "SEARCH_TEXT"`                                 |
| Create       | `gh issue create --repo comonadhq/cocode --title "TITLE" --body-file BODY_FILE`                            |
| Read         | `gh issue view ISSUE --repo comonadhq/cocode --json number,title,body,labels,comments,assignees,state,url` |
| Edit body    | `gh issue edit ISSUE --repo comonadhq/cocode --body-file BODY_FILE`                                        |
| Comment      | `gh issue comment ISSUE --repo comonadhq/cocode --body-file COMMENT_FILE`                                  |
| Add label    | `gh issue edit ISSUE --repo comonadhq/cocode --add-label LABEL`                                            |
| Remove label | `gh issue edit ISSUE --repo comonadhq/cocode --remove-label LABEL`                                         |
| Close        | `gh issue close ISSUE --repo comonadhq/cocode`                                                             |

When a skill says to publish a ticket or specification, create a GitHub issue.
When a skill says to fetch a ticket, read its body and comments.

## Pull requests as a request surface

PRs as a request surface: no.

## Wayfinding operations

### Map storage

Create one parent issue with `wayfinder:map`.
Use the map headings from `astack:wayfinder`.
Default decision record: `Decisions so far`.
Use that section in the map body unless Notes names another record.
Refer to each map or ticket by its linked title.

### Children

Give each child exactly one label from this set.
Use `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling`, or `wayfinder:task`.
Keep triage labels off maps and decision tickets.

Create all issues before adding their relationships.
Use real issue numbers when you add parent and dependency links.
For a new child, add `--parent MAP` to its create command.
For an existing child, use `gh issue edit CHILD --repo comonadhq/cocode --parent MAP`.

### Blocking

Use native GitHub issue dependencies.
Add a blocker with `gh issue edit CHILD --repo comonadhq/cocode --add-blocked-by BLOCKER`.
Remove one with `--remove-blocked-by BLOCKER`.
A child becomes unblocked when all its blockers are closed.

### Frontier

Read the map's children with `gh issue view MAP --repo comonadhq/cocode --json subIssues,subIssuesSummary`.
Read each candidate with `gh issue view CHILD --repo comonadhq/cocode --json state,assignees,blockedBy`.
Fetch every page of children and blockers before selecting work.
The frontier contains open, unassigned children whose blockers are all closed.
Choose the first eligible child in map order.

### Claim

Assign a ticket before starting its work.
Use `gh issue edit CHILD --repo comonadhq/cocode --add-assignee "@me"`.

### Resolution

Post the answer as a comment before closing the issue.
Link its assets instead of copying their contents into the ticket.
Close the child after recording the answer.
Update the default map section or the record named by Notes.
Keep each decision summary short.
Link the resolved ticket.
