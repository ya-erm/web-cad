# Delete part

Removes parts from the model starting at this point in the history. It is a feature: the parts remain in the earlier steps, and you can undo the deletion by suppressing or deleting the feature.

**Toolbar:** **Delete part** · also the **Delete part** command in the context menu of the [Parts list](parts).

Select one or more rows in the [Parts list](parts) and press `Del` or `Backspace`. This adds one feature for all selected parts. Selecting only a face, edge, or vertex does not delete the part.

## Steps {#steps}

1. Click **Delete part**.
2. In the **Parts to delete** field, select parts.
3. Click ✓ (`Enter`).

## Composite parts {#composite}

- Deleting an [open composite part](composite-part) removes only the composite: the parts it is made of stay.
- With **Dissolve composite parts** checked, the composite parts selected are not deleted but dissolved. A closed one falls apart into its parts, with their names, colors and materials back; an open one just goes. Parts that are not composites are left alone.

The **Dissolve composite part** command in the Parts list's context menu adds such a feature.

> **Tip.** If you just want a part out of the way, hide it with the eye icon in the Parts list — this does not change the history.

| Action | What changes |
|---|---|
| **Hide** a part | Visibility only. Its geometry stays in the model and is available to later features. |
| **Delete part** | Adds a feature. The body is absent from that point onward; earlier steps stay intact. |
| **Delete** a feature in the feature list | Removes the construction step itself. Dependent features may fail. |
