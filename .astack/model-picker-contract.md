# iOS model picker

## Observable behavior

- [criterion:PICKER-LIST-KEEPS-HALF] For every column height the pinned options take at most half of the picker column and scroll inside it. The model list keeps the other half.

## Observations and limits

ADR 0010 D3 holds the decision.
The control reads the source of the picker, because no mobile test runs a layout.
The simulator walk on an iPhone 17e shows 6 of 6 models with shared context on.
