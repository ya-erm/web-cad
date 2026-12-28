# Transform

Moves, rotates or scales parts — or copies of them.

**Toolbar:** **Transform**

## Moving with the mouse {#free}

Double-click a face or select one or more rows in the [Parts list](parts). Press `M`, choose **Move and rotate** from the part's context menu or drag a selected part directly. The whole part moves with its color, edges and opacity intact. All changes up to ✓ or `Enter` form a single history step. Press `Esc` to discard the preview.

- Drag the center ball or the part itself to move in the screen plane. An orange dot marks a nearby vertex, edge midpoint, circle center or planar face center on another part. The grab point snaps there in 3D. Hold `Shift` to disable snapping.
- Drag an arrow to translate along its axis or an arc to rotate. Click an arrow or arc to enter a precise distance or angle. The dialog shows the resulting X, Y and Z translations and rotations.
- The default pivot is the center of the selection's bounding box. `Alt`+click to relocate it, for example to a vertex or hole center. `Alt`+click the ball to reset it. To match two vertices, place the pivot on the first and drag it to the second.

### Drag increments

| While dragging | Translation | Rotation |
|---|---|---|
| No modifier | 0.1 mm | 1° |
| `Shift` | 1 mm | 15° |
| `Alt` | 0.01 mm | 0.1° |

These increments also apply to copies and face alignment. You can change modifiers during a drag. Geometry snaps and typed values retain their precision.

## Copying {#copy}

Select parts and press `Ctrl+C`, then `Ctrl+V` in the same Part Studio. On Mac, `Cmd` works too. A copy appears to the right with a 5 mm gap. Position it and click ✓. You can also choose **Copy part** from the context menu or start dragging with `Ctrl` or `Cmd` held down. The copy uses the source bodies at this point in the history.

## Align faces {#align}

Press `J`, select a planar face of the moving part, then a planar face of the stationary part. Their centers coincide and their normals face each other. Set the **Gap** or **Angle**, click **Rotate 90°** or check **Flip normal**. To move a group, select the parts before pressing `J`.

You can also right-click a planar face and choose **Align faces**. A manipulator appears at the joint when you select the second face.

- Drag the blue ring to turn the part around the stationary face normal. The ring faces the camera so you can grab it even from the side.
- Drag the blue arrow to change the gap. The red and green arrows control X and Y offsets along the stationary face. Drag the center to slide in both directions in the plane of the face.
- Click a ring or arrow to enter an increment. The dialog fields set the resulting values.

Alignment keeps references to the faces. To join the bodies afterwards, select both parts and choose **Merge parts** from either part's context menu. This creates a separate [Boolean](boolean) feature.

## Steps {#steps}

1. Click **Transform**.
2. Choose the **Transform type**.
3. In the **Parts to transform** field, select parts.
4. Set the options of the selected type (see below).
5. To keep the original part in place, turn on **Copy part**.
6. Click ✓ (`Enter`).

```figure
image: ../images/transform-result.png
alt: The original blue plate and an offset orange copy
caption: Translation with Copy enabled: X = 50 mm, Y = 0 mm, Z = 15 mm. The original part stays in place.
width: 480
```


## Transform types {#types}

| Type | Options |
|---|---|
| **Translate by XYZ** | **X**, **Y**, **Z** — translation along the coordinate axes (default 0, 0, 10 mm). |
| **Free move** | [Manipulator](#free), angles and offsets along three axes. |
| **Align faces** | [Two planar faces](#align), gap and angle. |
| **Translate by entity** | **Direction** — a sketch line, an edge, a planar face or a plane (along the normal), a cylindrical face (along the axis), a [mate connector](mate-connector) (along its Z axis); **Distance** and a flip button. |
| **Rotate** | **Axis** — a sketch line, a linear or circular edge, a cylindrical face, a mate connector; **Angle** and a flip button. |
| **Scale uniformly** | **Point** — the center of scaling (a vertex, a sketch point, the origin, the center of a circular edge; if none is selected — the origin); **Scale** — the scale factor (greater than 0). |
| **Mate connector to mate connector** | See [below](#mates). |

**Copy part** — a new copy of the part is moved instead of the part itself.

Mate connectors [owned](mate-connector#owner) by the moved part move with it (except with **Copy part**).

## Mate connector to mate connector {#mates}

Aligns parts so that one [mate connector](mate-connector) takes the place of another: their origins and axes coincide.

1. Create a mate connector on the part to move (for example, at the center of its bottom face) and a mate connector at the destination.
2. In **Transform**, choose the **Mate connector to mate connector** type.
3. Select the **Parts to transform**, then the **Mate connector to move** and the **Destination mate connector**.
4. Click ✓.

> **Tip.** To turn the part as you align it, change **Flip primary axis** or **Rotation about Z** on a mate connector.

## See also {#see-also}

[Mate connector](mate-connector), [Linear pattern](linear-pattern), [Circular pattern](circular-pattern).
