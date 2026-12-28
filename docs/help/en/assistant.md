# AI Assistant

Sign in and open a document. **AI Assistant** appears in the top bar for accounts with access. An internet connection is required. Drag the left edge of the panel to resize it. Double-click the edge to restore the default width.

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

## Document chats

The plus in the header starts a chat. The clock opens history. Closing history or settings returns to the chat and keeps your draft. Closing the chat panel stops a request and discards the preview.

The server stores chat text separately for each account, document and workspace. To continue on another device, sign in to the same account and open the same cloud document and workspace. To migrate older conversations, open the assistant in the original browser first. Images and pending proposals are excluded. The trash button removes a chat on all devices.

## Data and access

Sending a request shares the message, up to ten recent messages, document summary including tab names, active tab parameters, selection, measurements, model query results and attached image with the assistant server and Codex. This applies to local documents too. Avoid sending confidential data. Large models may be summarized partially.

The owner can use the gear in the chat header to **Manage access**. Choose **Answers only** or **Answers and edits** and a daily request limit for a registered user, then click **Save**. Access is off by default. Requests count against the connected Codex plan. Queries and corrections may take multiple requests. Counters reset at midnight UTC.
