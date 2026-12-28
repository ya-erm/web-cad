# Parts and appearance

A part is a separate solid body in the Part Studio. Parts are created by features with the **New** operation ([Extrude](extrude), [Revolve](revolve), and others), by [import](import), by [patterns](linear-pattern), and by [split](split). By default they are named **Part 1**, **Part 2**, and so on.

## Parts list {#parts-list}

Double-click a face in the graphics area to select a whole part. Hold `Shift` to add another. Right-click a part in the model or in the list to [move, copy or align parts](transform). Select several parts to also see **Merge parts** in the menu.

The **Parts** list is below the feature list. The header shows the number of parts. With many parts, drag the line between the lists up to give them more room (see [Left panel size](interface#left-panel)).

- Click to select a part (click again to deselect it). For a single selected part, the [measure panel](measure) shows the volume, surface area, mass, and center of mass.
- To [delete](delete-part) one or more parts, select them in the list and press `Del` or `Backspace`. Press `Ctrl+Z` once to restore them all.
- Hover over a part in the graphics area to highlight its row. Hover over the row to highlight the part in the graphics area.
- The **Search parts** button next to the part count filters the list by part, surface, or composite part name. Press `Esc` in the search field to restore the full list.
- Double-click to rename (`Enter` saves, `Esc` cancels).
- The eye icon at the right of the row hides or shows the part: it appears on hover, and anywhere on the row's right end works.
- The eye in the **Parts** header hides all the parts (surfaces too) while any is shown, and shows them all when all are hidden — one undo step.
- Surfaces and [composite parts](composite-part) have sections of their own after the parts. The arrow at a composite part expands the parts it is made of.

## Context menu {#context-menu}

```figure
image: ../images/parts-menu.png
alt: A part context menu with visibility, export and color controls
caption: The menu applies to the selected part (or all the selected ones). The palette changes its color; Hide only changes visibility.
width: 350
```

Right-click a part in the list. With several parts selected (by clicking their rows), right-clicking one of them applies the menu to all the selected parts, except **Rename**; the items then read **Export parts** and **Delete parts**.

| Item | What it does |
|---|---|
| **Rename** | Changes the part name. |
| **Hide** / **Show** | Visibility of the part (the selected parts). |
| **Hide other parts** | Leaves only this part (the selected parts) visible. |
| **Show all** | Shows all parts. |
| **Material…** | The part's material (or all the selected parts') from the library or your own — the mass comes from its density, see [Measure](measure#material). |
| **Export part** / **Export parts** | Opens the export dialog for this part or all the selected ones, see [Import and export](import-export). |
| **Dissolve composite part** | For [composite parts](composite-part): adds a [Delete part](delete-part) with **Dissolve composite parts** checked — their parts are parts of their own again. |
| **Delete part** / **Delete parts** | Adds a [Delete part](delete-part) feature to the history — one for all the selected parts. |
| **Change color** | A palette of 20 colors and **Custom color…** for any color (for all the selected parts). |
| **Opacity** | The slider under the palette, 10–100 %: a see-through part shows what is inside and behind it. Dragging it is one undo step; mass and export are not affected. |

Color, opacity, name, and visibility are stored in the document. The color is preserved when you export to 3MF.

In the graphics area, right-click a part’s face, edge, or vertex and choose **Hide** or [**Export part**](import-export#export-parts).

> **Limitation.** You cannot set a part material in the UI yet: mass is calculated with a density of 7.85 g/cm³ (steel).
