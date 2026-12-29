# AI Assistant

Sign in and open a document. **AI Assistant** appears in the top bar for accounts with access. An internet connection is required. Drag the left edge of the panel to resize it. Double-click the edge to restore the default width.

Click **AI Assistant**. Choose any of your chats or click **New chat**.

## Asking about a model

Select a face, edge, tree feature, sketch dimension, assembly instance or drawing object. Check the context above your message. Use **Pin** to keep a selection while picking more geometry. Click **@** to search for a feature by name or type. Choose it again to remove it from the context.

For example, select an extrusion and ask “Change the depth to 8 mm”. Enter sends a message and Shift+Enter adds a line. The cube captures the current model view. The plus by the input attaches a JPEG, PNG or WebP. Click the thumbnail to remove it.

The assistant uses the [Agent API](agent-api). Ask it to measure geometry, create a document, add a Part Studio, copy and rotate parts, assemble them or create a drawing. It can query the model and retry a failed build.

For a U-shaped connection select two matching annular end faces pointing in the same direction. Ask for copies of standard 90° elbows and straight pipe. If matching separate parts exist in the current Part Studio and the axes are sufficiently far apart, the assistant can copy them and adjust the lengths of the straight sections. Check for interference with other parts.

## Review and undo

Use the control below your message to choose how to handle edits.

- **Only answer** answers questions without editing. This mode is also used when viewing a version.
- **Ask before editing** shows the plan and a thumbnail for solids. Click **Apply** or **Discard**.
- **Apply immediately** requires confirmation when enabled and applies validated geometry automatically. Switching chats resets this mode.

Ctrl+Z undoes a group of modeling operations. In an open sketch you can change driving dimensions. The changes stay in the draft until you finish the sketch. Finish the current feature before requesting other edits. If the document changes before you apply an answer, repeat the request.

Deletion, document creation, version and library actions and direct editor calls require confirmation. Check the command list. File, version and cloud actions run in order and some cannot be undone with Ctrl+Z.

You can ask to delete a Part Studio, assembly or drawing tab. The assistant shows the tab name and asks for confirmation before deleting it. The last tab and tabs used by other tabs cannot be deleted.

## Preview and revisions

When creating or editing a drawing, the preview shows the sheet with its views, dimensions and title block. Click the sheet to enlarge it. Click again or press Esc to close it. The snapshot stays in the chat after you apply or discard the change.

New and modified parts keep their colors in the thumbnail. Unchanged parts appear light gray. Under **Operations** or **Parts**, hover over a row or focus it with Tab. A corresponding body in the preview lights up in orange. A red silhouette shows the previous position of a removed part. Pause over the row to see its parameters.

Interactive highlighting is available while reviewing a proposal. History keeps a snapshot with unchanged parts dimmed. **Parts** shows dimensions and model colors. The assistant numbers copies of named parts. It can add the final length to the name of a generic straight pipe.

Type a change and click **Revise** or press Enter to request another proposal. The previous proposal stays in the chat without being applied. **Apply** and **Discard** keep your draft in the input so you can send it separately.

## Chats

Chats for the current document appear first, followed by **Other documents**. Each card shows the document used for the last request and the local date and time of the last message. Older chats use the last recorded task time when available. Unsent drafts without messages have no date.

Opening a chat keeps the current model open. Your next message uses the document and tab shown above the input. After you send it, the chat appears under that document with its full history.

To bring in a part, open the destination Part Studio and continue the chat. For example, ask “Insert the Flange part from Part Studio 1 of the Connector document”. The **Derived** feature requires the source document to be available in this browser. Review the source before applying.

The header shows the open chat’s title. Click **‹ Chats** to return to the list. It shows which chats are waiting for a reply or your review. The cross closes the entire panel. Opening the panel always brings up the list. You can type a draft and switch chats during a request.

Once the server accepts a task you can close the browser. The assistant continues checking the model and saves the answer and proposal in this chat. Click **Stop** to interrupt a running task. Unsent drafts stay in the open editor only.

**Apply immediately** works when the panel is hidden. After closing the editor, return to the original model tab and review the proposal manually. If the model has changed, request a new proposal. After a connection interruption, click **Retry** to resume the same submission or decision.

While the assistant works, the stars on the button twinkle and three dots move next to the chat status. Both stay still if you prefer reduced motion. The green count shows how many chats have unread replies. Open a chat marked **New reply** to clear its indicator.

Apply a proposal only in the document, workspace and tab it was prepared for. In a different document you can discard the proposal or request a revision for the current model. Archived previews cannot be applied again.

To continue on another device, sign in to the same account. To migrate older local conversations, open the assistant in the original document and browser first. To remove an entire chat and its previews on all devices, click the trash icon on the right inside the chat card and confirm deletion.

## Data and access

Codex continues the session in the same chat, document and workspace. Switching documents uses a separate session. A new chat starts fresh. After a request with an image or if no session is available, Codex uses recent messages for context. Deleting a chat also removes its sessions.

The private Codex Activity log records the time, status, per-call token usage, a hashed document identifier and document name when available for each model call. Names are limited to 120 characters. Prompts and replies are excluded.

For geometry checks the server receives a snapshot of the entire document, including local models. The snapshot and attached image stay in private cloud storage during processing. Codex receives the message, up to ten recent messages, a model summary, selection, measurements, model query results and attached image. Avoid sending confidential data.

In the editor or the documents list, choose **Settings → Manage AI Assistant**. Only administrators see this option. The page opens in a new tab. It shows users, documents, times, task outcomes, errors and token usage. Choose **Answers only** or **Answers and edits** and a daily request limit for a registered user, then click **Save**. Access is off by default. Requests count against the connected Codex plan. Queries and corrections may take multiple requests. Counters reset at midnight UTC.

Under **Users and access**, open **Details** below a name to see chat and message counts, applied and discarded proposals, active days, average task duration and the five most recent documents with tasks. The summary covers the user's entire retained history. Chats from before server-side processing contribute messages and saved decisions. Task duration and per-task usage are unavailable for those chats.
