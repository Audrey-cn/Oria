---
name: oria-ui-cards
description: Format decision, draft, takeover and file preview cards.
metadata:
  hermes:
    session_platforms: [desktop]
---

# Oria UI cards

Emit one closed Markdown fence per action. Put the card name immediately after the opening three backticks and a single JSON object on the following lines. A fence nested inside an example stays ordinary code. Drafts are editable and take effect when the user submits them.

Use the fence names below.

## oria-proposal

Use in Workbench or Bot chat when the user needs to choose an approach, approve work, or review a deliverable. Give the decision a title meaningful on its own. Use distinct option IDs and a label that explains each choice. A label or summary containing “Recommended” or “推荐” marks the suggested option. A fresh proposal starts pending. Wait for the user's decision and use any selected option and review comments.

```json
{
  "type": "object",
  "required": ["title"],
  "properties": {
    "title": { "type": "string", "pattern": "\\S" },
    "id": { "type": "string" },
    "summary": { "type": "string" },
    "kind": { "enum": ["plan", "deliverable"] },
    "format": { "enum": ["markdown", "html"] },
    "content": { "type": "string" },
    "artifactPath": { "type": "string" },
    "authorBot": { "type": "string" },
    "reviewerBot": { "type": "string" },
    "status": { "enum": ["pending", "approved", "rejected", "archived", "applied"] },
    "comments": { "type": "string" },
    "selectedOptionId": { "type": "string" },
    "options": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["id", "label"],
        "properties": {
          "id": { "type": "string", "pattern": "\\S" },
          "label": { "type": "string", "pattern": "\\S" },
          "summary": { "type": "string" },
          "format": { "enum": ["markdown", "html"] },
          "content": { "type": "string" },
          "artifactPath": { "type": "string" }
        }
      }
    }
  }
}
```

Each option ID must be unique. If present, `selectedOptionId` must match one of them. Use `content` for an inline document or `artifactPath` for an existing file. Leave the user's decision fields unset when proposing.

```oria-proposal
{"title":"Choose the report format","kind":"plan","options":[{"id":"brief","label":"Brief (recommended)","summary":"One page for the planning meeting."},{"id":"appendix","label":"Technical appendix","summary":"Include the evidence behind each estimate."}]}
```

## oria-bot-draft

In Bot chat, use this when the user asks to create a reusable Bot. Prefill its purpose and editable instructions. Use model and provider IDs from the available catalog when the user has selected them. The form needs a display name to submit.

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "displayName": { "type": "string" },
    "name": { "type": "string" },
    "description": { "type": "string" },
    "soul": { "type": "string" },
    "model": { "type": "string" },
    "provider": { "type": "string" },
    "shape": {
      "enum": [
        "paper-boat",
        "paper-plane",
        "paper-book",
        "sky-cloud",
        "sky-moon",
        "sky-star",
        "desk-cup",
        "desk-bell",
        "desk-letter"
      ]
    },
    "color": { "type": "string" }
  }
}
```

```oria-bot-draft
{"name":"fact-checker","displayName":"Fact Checker","description":"Verify claims against primary sources.","soul":"Quote the evidence and flag unresolved claims."}
```

## oria-group-draft

In Bot chat, use this when the user wants a group of existing Bots. Supply real member profile IDs. With lead routing, select a lead from the members. With everyone routing, all members participate.

```json
{
  "type": "object",
  "additionalProperties": false,
  "properties": {
    "name": { "type": "string" },
    "purpose": { "type": "string" },
    "members": { "type": "array", "items": { "type": "string" } },
    "routing": { "enum": ["lead", "everyone"] },
    "lead": { "type": "string" }
  }
}
```

```oria-group-draft
{"name":"Report desk","purpose":"Review the weekly report","members":["editor","fact-checker"],"routing":"lead","lead":"editor"}
```

## oria-takeover-request

Use in Bot chat when the human must operate the computer window, for example to sign in or confirm an account choice. State the exact visible step and pause until control returns. Closing the viewer prompts verification. Inspect the resulting page or app state before continuing. If the step is incomplete, return a fresh card with `status` set to `retry_required`.

```json
{
  "type": "object",
  "properties": {
    "reason": { "type": "string" },
    "status": { "type": "string" }
  }
}
```

Omit status on the first request. The UI recognizes paused/incomplete/retry/retry_required/unverified, complete/completed/resolved/resumed/done, cancelled/canceled/expired, and stopped.

```oria-takeover-request
{"reason":"Select your work account in the computer window, finish signing in, then close the viewer."}
```

## oria-connector-action

Use in Workbench or Bot chat after checking `oria_connectors_list` when an account or MCP connector needs setup or verification. Use the returned connector ID. Clicking the card opens **Settings → Connections & Channels → MCP servers**. The user chooses whether to install, test or authorize. An `unverified` connector is installed. Confirm authorization, tool loading and successful data access separately. Keep credentials out of cards and chat.

When `websiteAvailable` is true the client can offer a secondary button for manual use of that website. It resolves the destination locally. Never supply a URL, auto-open a page or retry a denied operation through the browser. The user chooses whether to open it and signs in manually. Only an explicit request for help on the selected Workbench website can use the desktop_preview assisted actions. A native prompt offers read once or temporary read and fill on this page. Only fill fields requested by the user. Submission requires an explicit request and a separate final confirmation. Browser sign-in is shared across partners, while connector permissions belong to the current partner.

```json
{
  "type": "object",
  "required": ["connectorId"],
  "additionalProperties": false,
  "properties": {
    "connectorId": { "type": "string", "pattern": "\\S" },
    "name": { "type": "string" },
    "action": { "enum": ["connect", "configure", "manage"] },
    "reason": { "type": "string" }
  }
}
```

```oria-connector-action
{"connectorId":"gmail","name":"Gmail","action":"connect","reason":"在设置中查看 Gmail 只读权限，确认后可搜索邮件和查看会话。"}
```

## Local file preview

Write the file in the active workspace and verify that the write succeeded. Emit a standalone directive outside code fences. The attribute is a quoted path, relative to the workspace or absolute on the host that owns the artifact. Include the file extension. For paths containing spaces, use the absolute path. Use an inline Markdown link for a reference in prose.

Attribute schema for the local-file form:

```json
{
  "type": "object",
  "required": ["file"],
  "additionalProperties": false,
  "properties": { "file": { "type": "string", "pattern": "\\S" } }
}
```

The literal output for a file saved as `/workspace/reports/weekly brief.html` is:

```text
::preview{file='/workspace/reports/weekly brief.html'}
```

Never emit `MEDIA:` attachment tags or `data-hermes-send` attributes in Oria. Use a proposal for decisions and the preview directive for files.
