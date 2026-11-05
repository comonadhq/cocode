# 0002. Agent skills use the existing tracker and domain documents

Status: Accepted
Date: 2026-11-05

## Context

Maintainer work already belongs in GitHub Issues for `vahaah/cocode`.
The repository already has a shared glossary and central ADRs.
Agent skills configuration belongs to that shared glossary.
The astack defaults assume root domain files unless the repository names its layout.
The maintainer approved GitHub, the default triage labels, and the existing document locations.

## Decisions

### D1. Agent skills resolve the repository's approved workflow

Agent instructions route tracker work to GitHub Issues in `vahaah/cocode`.
The five default triage roles keep their names.
Domain work uses `docs/internals/glossary.md` and `docs/adr/`.
PR discovery stays outside the request surface.

[criterion:AGENT-SKILLS-CONFIG] The installed documents preserve the approved tracker, default role mapping, domain destinations, and disabled PR request surface.

#### Formal claim

The model represents installation, pointer setup, and interpretation of the selected documents.
Readiness requires all three document routes to resolve.
The default decision record is the map's `Decisions so far` section.
The selected repository and domain destinations remain fixed.
Each of five triage roles maps to its own label name.
The five Wayfinder labels retain their approved names.

The model has one repository and three instruction routes.
It includes the glossary, ADR index, and ADR directory as domain destinations.
These are bounded safety claims with no fairness assumption.

#### Category composition

`resolveAgentSkills` interprets document text as the agent-skill configuration.
Its input contains the instruction block, three configuration documents, and selected contract data.
Its output contains repository, pointer, triage, Wayfinder, domain, and PR policy data.
The artifact carrier preserves this selected configuration.
The transformation has no filesystem effects.

The command reads files before interpretation and examines domain targets afterwards.
Equality compares repository strings, document sets, role mappings, domain sets, and the PR flag.
This change declares one interpretation arrow without custom composition, functor, or monad operations.
No identity or associativity witness is required for an undeclared composition operator.

#### Implementation correspondence

The validator's `documents` map corresponds to `Install`.
The instruction block's pointers correspond to `Wire`.
`resolveAgentSkills` corresponds to `Resolve`.
The resulting `configuration` owns the interpreted values for this control.

The maintainer owns the source documents.
The abstraction hides route extraction and role-table syntax.
Callers need the selected repository, labels, and domain destinations.
Deleting the control removes the executable check for those relationships.

#### Verification

The model is [.astack/models/AgentSkillsSetup.tla](../../.astack/models/AgentSkillsSetup.tla).
The configuration is [.astack/models/AgentSkillsSetup.cfg](../../.astack/models/AgentSkillsSetup.cfg).
The [.astack/agent-skills-controls.json](../../.astack/agent-skills-controls.json) matrix links the criterion to the document control.

Run `node .astack/validate-agent-skills.mjs` to compare actual documents with the selected contract data.
The CI lint job invokes the document control for every run.
The control examines each GitHub command's repository and each domain target's existence.
Run `astack check proof .astack/agent-skills-proof.json` for current formal evidence.
The model's negative control maps the agent role to the human label.

That change must violate `RoleNamesPreserved`.
An isolated document mutation must also fail the document control.
Read back GitHub labels separately after setup.

The model omits GitHub permissions, API delivery, agent compliance, and concurrent file edits.
The document control establishes correspondence for the selected configuration.
Maintainer review covers the operational guidance.

## Alternatives considered

- Local Markdown remains useful for drafts, but repository policy puts active maintainer work in GitHub.
- Root glossary defaults can create a second vocabulary source beside the existing glossary.
- Custom triage names require translation that the approved default names avoid.

## Consequences

Agent instructions have explicit routes for tracker, triage, and domain work.
A tracker migration must update those routes and the selected contract data together.
The setup control remains separate from application behavior and the existing questionnaire proof.
