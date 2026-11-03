# 0001. Questionnaire identities stay separate from option wording

Status: Accepted
Date: 2026-11-03

## Context

Structured questionnaires return answers to an MCP caller while its tool call waits.
Text question rounds instead turn selections into a composer reply.
The shared option representation serves both paths and both client implementations.
Text parsing keeps an option's first sentence, but a structured option can carry a separate explanation.

## Decisions

### D1. Structured choices retain their identities, labels, and explanations

The client submits server-assigned option IDs and displays the supplied wording separately.
The shared conversion preserves explanatory descriptions for both renderers.
A stored description that repeats its label adds no separate explanation.
Text question rounds retain their existing parsing and reply behavior.

[criterion:QUESTIONNAIRE-DESCRIPTION] Both client presentations retain an option's explanation without changing its label or submitted identity.

#### Formal claim

The finite model checks one question with two options, two labels, and four description classes.
Those classes cover absence, a repeated label, one sentence, and multiple lines.
`Project` preserves each explanation after the existing storage fallback.
`RenderWeb` and `RenderMobile` preserve the projected choice data in either order.
No fairness assumption is needed for these safety claims.

#### Category composition

`questionRoundFromRequest` maps stored questions and defaults to `QuestionRound | null` without effects.
The changed contract has one pure arrow and introduces no custom composition, functor, or monad.
Its equality is structural equality of ordered questions and options, including explanations.
The ordinary call sequence stores questions before conversion and renders the result afterwards.

#### Implementation correspondence

`questionRoundRequestQuestions` corresponds to `Store`, including its fallback from an absent description to the label.
`questionRoundFromRequest` corresponds to `Project` and keeps the explanation separate from the label.
`QuestionRoundSheet` corresponds to `RenderWeb`, and `QuestionRoundCard` corresponds to `RenderMobile`.
The model represents visible choice data, not CSS layout or native accessibility behavior.

#### Verification

The model is [.astack/models/QuestionnaireDescriptions.tla](../../.astack/models/QuestionnaireDescriptions.tla).
Its configuration is [.astack/models/QuestionnaireDescriptions.cfg](../../.astack/models/QuestionnaireDescriptions.cfg).
The [.astack/questionnaire-description-controls.json](../../.astack/questionnaire-description-controls.json) matrix links the criterion to shared and browser controls.
The shared test calls the real conversion and checks exact descriptions and tagged submissions.
The browser control checks visible explanation text and preserves the existing submission assertions.
The negative control removes description retention from `Project` and must violate `OptionDescriptionsPreserved`.
The model omits request lifetimes, network transport, provider behavior, and rendering engines.

## Alternatives considered

- Join explanations into labels. This changes choice labels and mixes presentation with the protocol's answer identity.
- Apply the text parser to structured options. Its first-sentence rule discards context supplied for an active request.

## Consequences

Both renderers share the same interpretation of option wording.
Descriptions cannot change the tagged option identity sent back to the caller.
Existing text questionnaires retain their compact replies.
