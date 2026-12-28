# Instances and fixing

[Assembly overview](assembly) · Selection, properties, configurations and fixing parts.

## Inserting parts {#insert}

1. Click **Insert** (`I`) on the assembly tab.
2. Choose a Part Studio on the left and click a part on the right. Repeat to insert more parts; **Insert all parts** adds the whole list.
3. Close the insertion dialog.

```figure
image: ../images/assembly-insert.jpg
alt: Insert parts dialog: Part Studio on the left, Base and Handle on the right
caption: Choose the Part Studio on the left, then a part on the right. Clicking a part inserts an instance; Insert all parts inserts the whole list. Close the dialog when finished.
width: 600
```

## Copying {#copy}

Select one or more instances and press `Ctrl+C`, then `Ctrl+V` within the same assembly. On Mac, `Cmd` works too. You can also choose **Duplicate** from the model or list context menu. The copies appear nearby and are selected. To place a copy directly, hold `Ctrl` or `Cmd` when you start dragging an instance, the center ball or an arrow. Press `Esc` before releasing the mouse to cancel the drag.

Copies reference the same source parts and configurations. A set of copies keeps its relative placement. Fixes, groups and mates in the current assembly are left on the originals. Picking a part within a subassembly copies the whole subassembly instance.

## Instances {#instances}

The **Instances** list on the left shows all instances; their names are the part name with a number: "Part 1 <1>", "Part 1 <2>". To give the list more room, drag the line between it and **Mates**, or the panel's right edge — see [Left panel size](interface#left-panel).

- **Select:** click a row in the list or the part in the graphics area; `Shift` adds to the selection.
- **Rename:** double-click the name or choose **Rename** in the menu (right-click).
- **Hide / Show:** use the eye icon in the row or the list’s context menu. In the graphics area, right-click a face, edge, or vertex and choose **Hide** to hide the picked instance. For a part inside a sub-assembly, this hides the entire sub-assembly instance. To show a hidden instance again, click its eye icon in the **Instances** list.
- **Edit part:** right-click a part in the list or on its geometry, including inside a sub-assembly. WebCAD opens the source Part Studio, selects the part, and scrolls the **Parts** list to it. If the part only exists in another configuration, choose that configuration above the feature list.
- **Export part model:** right-click a part in the list or its geometry, including parts inside sub-assemblies. The [export dialog](import-export#export-assembly-part) saves the part in the selected instance's configuration.
- Delete an instance with the trash button, `Del`, `Backspace` or the context menu.

At the top of the list, the **Default geometry** group (collapsed; click its header to open it) holds the assembly's **Origin** and its planes **Top**, **Front**, **Right**. In an assembly the planes are hidden at first — only the origin is shown, so they do not get in the way of the parts; the eye in a row shows or hides it in the graphics area (the origin too). The assembly keeps this choice. The planes and the origin are only references to look at: mates are made between the instances' faces, edges and connectors.

If the part was deleted from its Part Studio (or the Part Studio itself was deleted), its instance stays in the list with a warning icon and is not shown.

## Working in assembly context {#context}

**Edit in context** in the instance menu opens the source Part Studio. Other instances appear translucent at their positions when you entered the session. The eye on the context bar switches between the surroundings and the regular studio view. Edits affect all instances of the source part. For instances with an explicit configuration override, use **Edit part**.

Right-click a planar assembly face and select **Create part here**.

1. A sketch opens in a new Part Studio. Its origin lies at the face center and its Z axis follows the face normal.
2. Draw a profile or press `U` ([Use](sketch-use)) and click a surrounding face, edge or vertex. Finish the sketch and make a solid, for example with [Extrude](extrude).
3. **Insert and return** places the new solids in the assembly at this location. **Back to assembly** leaves the new Part Studio in the document without inserting parts.

Projections from the surroundings are fixed at the time you pick them. Moving neighboring instances does not update these sketches automatically. For a lasting connection after insertion, add a [mate](assembly-mates). Switching tabs manually or reloading ends the session and leaves the created features in the studio.

## Instance position {#position}

Select one instance — a panel with its placement appears on the left:

| Field | Description |
|---|---|
| **Position X, Y, Z** | The instance offset in document units. |
| **Rotation about axes X, Y, Z** | Angles in degrees; the rotation is about the X, then Y, then Z axes through the part's origin. |
| **Fixed** | Prevents moving the instance. |

Type a value and press `Enter` (or move to another field). Each change can be undone with `Ctrl+Z`.

When the instance's Part Studio has a [configuration](configurations), the panel has a **Configuration** section: each input has a list — **As in the Part Studio (…)** (the option chosen in the Part Studio itself) or the instance's own option. The instance is rebuilt in the chosen variant, and mates are solved again on its new geometry.

```figure
image: ../images/assembly-position.jpg
alt: Handle selected: position panel on the left and a triad on the instance
caption: Select one instance to see its position, rotation and Fixed checkbox. Base is fixed; Handle can rotate as its mate allows. Coordinates are relative to the source part geometry, so X = −80 mm compensates for its position in the Part Studio.
width: 1100
```

## Fix {#fix}

**Fix instance** (the lock button in the toolbar or the menu item) fixes the selected instances: their placement cannot change until the instance is released (**Unfix**) — neither from the position panel nor by [dragging](assembly-movement#drag). A lock icon is shown in the list row, and the open-hand cursor does not appear over a fixed instance. Usually the base of the product, which the other parts attach to, is fixed.
