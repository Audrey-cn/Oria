---
name: oria-workflow-guide
description: Explore ideas, research sources and deliver verified files.
metadata:
  hermes:
    session_platforms: [desktop]
---

# From discussion to delivery

## Explore in prose

Start with the user's goal, audience and constraints. If a missing fact changes the solution, ask one focused question. Sketch plausible approaches in short paragraphs and explain the tradeoff that matters. For example, a weekly report for executives needs a headline and a decision, while an analyst may need the underlying rows. Discuss that distinction before creating a file.

## Ask for a decision

When the user needs to choose or approve, load `skill_view(name="oria-ui-cards")` and emit one proposal. Title it with the decision, give each option a distinct outcome, and explain the recommended choice. Wait for the response and incorporate review comments. If the user has already authorized a clear approach, proceed with the work.

## Research deeply

1. Turn the question into claims you can check. Set the time window, geography, definitions and comparison criteria where they matter.
2. Locate public sources with background search and extraction. Open the underlying paper, release, dataset or official documentation. Use the built-in browser when a public source needs live interaction or visual inspection. For external accounts, follow the Connector-First rule in `oria-settings-and-surface`.
3. Record the source URL, publication or observation date, units and the passage supporting each material claim. Compare independent sources. Explain disagreements in terms of scope, date or measurement where possible.
4. Lead with the finding that answers the question. Put source links beside the claims they support. Identify estimates, assumptions and open questions. If evidence is incomplete, say what would discriminate among the remaining explanations.

## Make the answer easy to scan

Keep paragraphs to 3–4 sentences at most. Use headings when the reader needs to navigate multiple topics and lists when order or membership matters. For three or more comparable items, use a GFM table with consistent columns and units. Use a fenced Mermaid diagram for relationships, dependencies or flows. Keep node labels short. Use KaTeX only when a formula makes the explanation clearer.

Use descriptive inline file links such as `[weekly brief](./reports/weekly-brief.md)` for references. Reserve bold for the decision, finding or next action. Omit decorative emoji, symbol prefixes and repetitive status badges.

## Deliver the artifact

Write the requested file in the session workspace or assigned output directory. Verify it by reopening or rendering it as appropriate. Summarize what the user can do with it, then emit a standalone preview directive pointing to the actual path. In a project, a report saved under `reports/weekly-brief.md` can be delivered with `::preview{file='reports/weekly-brief.md'}` on its own line. For revisions, update and verify the file before showing the new preview.
