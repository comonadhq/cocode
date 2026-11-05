# Domain documents

This monorepo uses one shared glossary and central architecture decision records.
The existing locations remain authoritative.

## Read before domain exploration

Read `docs/internals/glossary.md` before exploring a domain.
Read `docs/adr/README.md` and the accepted ADRs relevant to the proposed change.
Read a context map first if the repo later adopts one.

## Vocabulary

Use the glossary's terms in tickets, designs, hypotheses, and test names.
Resolve ambiguous terms with `astack:domain-modeling`.
Add resolved domain terms to the existing glossary.
Keep duplicate glossaries out of package directories.

## Decisions

Create an ADR only when the choice meets the criteria in `astack:write-docs`.
Keep accepted records in `docs/adr/`.
State any conflict with an accepted ADR.
Explain why the decision needs review.
Preserve superseded decisions and their reasons.

## Missing documents

Proceed silently when an optional domain document does not exist.
Create a document when a resolved term or qualifying decision needs it.
Setup keeps the existing document layout and creates no empty domain files.
