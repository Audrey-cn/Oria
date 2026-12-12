# Response Summary (C-6)

## Responsibility

- Collapse long assistant responses behind a deterministic, extractive summary so the main output stays scannable.
- `summarizeResponse` (pure, no model): decides `shouldCollapse` (char/line thresholds), and derives a one-line title, a heading outline, and a plain-text preview.
- `CollapsibleResponse` (renderer): wraps a fully-rendered response; shows the summary + an expand toggle when long, or the children directly when short.

## Non-Goals

- Does NOT call the model. It is the cheap default / fallback; a model-assisted summary can layer on top later (mirrors the Context Engine extractive fallback).
- Does NOT mutate or truncate the response. The full text is preserved verbatim — it still flows into the model context elsewhere (`ChatMessage.content` is untouched). This only controls what the reader sees first.
- Does NOT render markdown itself. `MarkdownRenderer` lives in the chat-shell module and is passed in as `children` (keeps the FSD feature→module boundary).

## Public Entry (`index.ts`)

- `summarizeResponse(content, options?) → ResponseSummary` (`shouldCollapse`, `title`, `outline[]`, `preview`, `charCount`, `lineCount`)
- `CollapsibleResponse` — `{ content, language, expanded?, onExpandedChange?, children, options? }`
- Types: `ResponseSummary`, `ResponseSummaryOptions`

## Wiring

- `MessageBubble` (chat-shell) wraps the assistant `MarkdownRenderer` in `CollapsibleResponse`, keyed by `response:${message.id}` through the existing `expandedItemState` / `onExpandedItemChange` props (same mechanism as PlanSteps).
- Only settled assistant messages pass through `MessageBubble`; the live streaming turn is rendered separately (`StreamingText`), so responses never collapse mid-stream.

## Thresholds (defaults)

- Collapse when `charCount > 1400` or `lineCount > 32`. Preview 240 chars, outline capped at 6 headings.

## Verification

- `npm run -s typecheck`
- `npm run -s lint`
- `npm run -s check:boundaries`
- `npm run -s verify:ui`
- Unit: `tests/unit/summarize-response.test.ts` (core), `tests/unit/collapsible-response.test.tsx` (short→passthrough, long→collapsed summary, expanded→full + collapse, i18n)
