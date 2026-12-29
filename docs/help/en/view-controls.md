# View controls

## Mouse {#mouse}

| Action | Mouse |
|---|---|
| Rotate | Right button + drag |
| Pan | Middle button + drag, or `Ctrl` + right button + drag |
| Zoom | Mouse wheel; zooms toward the point under the cursor |
| Zoom to fit | Double-click the middle button |
| Select | Left button |
| Context menu | Right-click without moving |

The view rotates around the point on the part under the cursor (if there is no part under the cursor, around the center of the view). Choose the rotation mode in **Settings** → **Rotation**:

- **Free rotation**: the model rotates around the screen axes (as in Onshape);
- **Turntable (Z up)**: rotation around the Z axis; the horizon does not tilt. Keep tilting over the top or the bottom of the model to look at its far side: the view turns upside down and the horizon stays level. Upside down, dragging sideways still pulls the side of the model nearest to you along with the pointer.

**Turntable (Z up)** is selected by default. Your choice is saved in the browser.

## iPad and Apple Pencil {#touch}

In **Settings** → **Touch and Apple Pencil**, enable **Navigate with fingers** (on by default). This preference is saved in this browser. This section appears only on iPad, including Safari in desktop mode. An attached Apple Pencil cannot be detected in advance: pen input is recognized from pointer events.

| Action | Gesture |
|---|---|
| Rotate | Drag one finger in the graphics area |
| Pan | Move two fingers together |
| Zoom | Pinch or spread two fingers |
| Select | Briefly tap an object |

In a sketch, one finger **pans the view**, keeping the working plane's orientation. A brief tap selects an object or places a point with the current tool; panning and zooming do not draw geometry.

**Apple Pencil** works like the left mouse button: select objects, draw and drag sketch elements, use manipulators and move assembly instances. Fingers control the camera. A gesture hint appears at the bottom of the graphics area on touch screens.

With **Navigate with fingers** off, touches work like the left mouse button as before. Drag the view cube in the top-right corner to rotate; the **Zoom to fit** button below it fits the model to the screen.

## View cube {#view-cube}

The cube in the top-right corner of the graphics area rotates together with the model. Click a face of the cube (**Front**, **Top**, **Right**, and so on) to view the model from that side; click an edge or a corner to view it at an angle.

- **Arrows by the cube** appear while the pointer is over it. The triangles at its sides turn the view 90° to the next face (▶ — the right face towards you, ▲ — the top one); the two curved arrows by the top right corner roll the view 90° about the line of sight: the upper one counterclockwise, the lower one clockwise. This lays the cube on its side. Quick clicks add up: two make a half turn. With the **Turntable (Z up)** rotation mode the next mouse rotation lines the Z axis up with the screen's vertical again: up, or down if the view is upside down.
- **Drag the cube** with the left or the right button to rotate the view, as right-dragging in the graphics area does (about the centre of the view; the rotation mode from **Settings** applies here too).
- **Right-click the cube** (without dragging) for its menu: the standard views, isometric, dimetric, trimetric, **Zoom to fit** (`F`) and **Perspective**.

## View menu {#view-menu}

```figure
image: ../images/view-menu.png
alt: The view cube and standard view menu with shortcuts
caption: The Views menu below the cube: standard orientations, perspective and plane/sketch visibility.
width: 228
```

Buttons below the view cube:

| Button | What it does |
|---|---|
| **Zoom to fit** (`F`) | Zooms the view so that the whole model fits. |
| **View normal to** (`N`) | In a sketch, looks perpendicular to the sketch plane; if a planar face or plane is selected, perpendicular to it; otherwise, shows the top view. |
| **Section view** | Cuts the model with a plane, see [Section view](section-view). |
| **Views** | Standard views, perspective, and visibility of reference objects (see below). |

The **Views** menu:

For a clean screenshot, open the menu below the cube and clear **Show mate connectors** and **Show origin**. Lower **Edge contrast** to soften the lines between faces. At 0% edges disappear but remain selectable. Restore 100% and enable the checkboxes to return to the default view. Objects hidden in the tree stay hidden.

Use **Show pinned dimensions** to hide or restore all [dimensions on the model](measure). Your browser remembers edge contrast, perspective and the visibility of connectors, origin, planes, sketches, dimensions and their contours separately for each tab of each document. These settings are restored after a reload.

| Item | Keys |
|---|---|
| **Front**, **Back**, **Left**, **Right**, **Top**, **Bottom** | `Shift+1` … `Shift+6` |
| **Isometric**, **Dimetric**, **Trimetric** (a group of their own) | Isometric — also `Shift+7` (the menu does not show the key) |
| **Perspective** | Toggles perspective projection (orthographic by default). |
| **Show planes** | `P` shows or hides planes |
| **Show sketches** | `Shift+H` shows or hides all sketches |

## Keyboard {#keyboard}

| Keys | Action |
|---|---|
| `←` `→` | Rotate the view 15° around the vertical axis |
| `↑` `↓` | Rotate the view 15° around the horizontal axis |
| `Shift` + arrow | Rotate 90° |
| `Shift+Z` | Zoom in |
| `Z` | Zoom out |
| `F` | Zoom to fit |
| `N` | View normal to |

You can hide the origin, individual planes, sketches, and helices with the eye icon in the [feature list](feature-list), and parts in the [parts list](parts).
