# Codex assistant

Sign in and open a document. **Assistant** appears in the top bar for accounts with access. An internet connection is required. Drag the left edge of the panel to resize it.

## Asking about a model

Select a face, edge, tree feature, sketch dimension, assembly instance or drawing object. Check the context above your message. Use **Pin** to keep a selection while picking more geometry. You can also choose a feature from the list.

For example, select an extrusion and ask “Change the depth to 8 mm”. For a fillet, select edges and specify a radius. Enter sends a message and Shift+Enter adds a line. The cube captures the current model view. The plus by the input attaches a JPEG, PNG or WebP. Click the thumbnail to remove it.

## Review and undo

- **Discuss** answers questions without applying edits. This mode is also used when viewing a version.
- **Review** builds a separate candidate. Inspect the operations and the thumbnail for solids. Click **Apply** or **Discard**.
- **Auto** requires confirmation when enabled and applies validated edits immediately. Switching chats resets this mode.

Ctrl+Z undoes an edit group. In an open sketch you can change driving dimensions. The changes stay in the draft until you finish the sketch. Other open feature dialogs allow discussion only. If the document changes before you apply an answer, repeat the request.

Supported operations include creating simple profiles and extrusions, changing numeric parameters, moving instances or drawing views and adding notes. A successful rebuild does not establish design intent. Check the result.

## Data and access

Sending a request shares your message, recent conversation, document summary including tab names, active tab parameters, selection, available measurements and attached image with the assistant server and Codex. This applies to local documents too. Avoid sending confidential data. Large models may be summarized partially.

Use the header controls to start a chat or open history. This browser keeps up to 12 chats with 60 messages each per account, document and workspace. Images and pending proposals are excluded. Closing the panel stops a request and discards its preview. You can delete chats in history.

The owner can use the gear in the chat header to **Manage access**. Choose a role and daily request limit for a registered user, then click **Save**. Access is off by default. Requests count against the connected Codex plan. Counters reset at midnight UTC.
