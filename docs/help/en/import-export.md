# Import and export

```figure
image: ../images/export-dialog.png
alt: The 3MF export dialog with mesh resolution, units and selected parts
caption: Check the Parts row before exporting. Mesh resolution is available for STL, OBJ and 3MF; STEP does not need it.
width: 460
```

## Save the model view as PNG {#export-png}

The preview below the background options shows the full PNG at its original aspect ratio. The frame follows the image edges. The checkerboard indicates transparency and is omitted from the file.

In the **Size** row, enter the width to the left of × or the height to the right, in pixels. The other field updates automatically to preserve the graphics area's aspect ratio, rounded to the nearest pixel. Resizing the window keeps the last value you entered. The arrow button restores both original dimensions.

For larger images the model is rendered again at the chosen resolution. The maximum for each field depends on the aspect ratio, device capabilities and a budget of 16,777,216 pixels per image. The dialog shows the limit if you exceed it.

In a Part Studio or assembly, set the camera and [object visibility](view-controls). Click **Export → PNG** at the top right. Choose **As shown**, **White** or **Transparent** for the background and click **Export**.

The image covers the entire graphics area, including visible pinned dimensions and their visible contours. Selecting parts does not crop the image. Editor panels, the view cube and selection highlights are omitted.

## Exporting parts {#export-parts}

1. Select the parts to export in the [parts list](parts). If no parts are selected, all visible parts are exported.
2. Click **Export** in the top-right corner. In the parts list context menu, choose **Export part** or **Export parts** when several are selected.
3. In the **Export parts** dialog (the **Parts** tab), choose the **Format**, **Resolution** (for mesh formats), and **Units**. They are remembered for the next export.
4. Click **Export**; the browser downloads the file.

To export one part directly from the Part Studio graphics area, right-click its face, edge, or vertex and choose **Export part**.

The **WebCAD** tab saves the whole document as `.webcad` or `.webcad.json`. See [Project files](documents#project-files).

| Format | What is saved |
|---|---|
| **STEP (.step)** | Exact geometry (B-rep), placements, names, and body and face colors. |
| **STL binary (.stl)**, **STL ASCII (.stl)** | A triangle mesh for 3D printing. |
| **OBJ (.obj)** | A triangle mesh with normals; each part is a separate object. |
| **3MF (.3mf)** | A mesh with part colors and units, for 3D printing. |

**Resolution** (**Coarse**, **Medium**, **Fine**) sets the mesh accuracy for STL, OBJ, and 3MF: the higher it is, the smoother the curved surfaces and the larger the file. **Units**: mm or inch. Several selected parts are saved to one file. The format, resolution, and units of the last export are remembered in this browser and picked in the dialog right away the next time.

The STL, OBJ, and 3MF mesh includes every face of the body, so it is closed, with no open edges. A face the kernel cannot split into triangles (a wall another body touches along a line, for example) is fixed in a copy of the body and meshed again. If that does not help either, the export fails with "Some faces could not be split into triangles", and no file with holes is saved.

The file is named after the part when there is one, otherwise after the document. When the document is now one of its [versions](versions) — the version is open for viewing, or the document has not changed since it was made — the version's name is added: "Part v3.stl". When something changed after the latest version, the name has no version.

## Exporting an assembly {#export-assembly}

On an [assembly](assembly) tab, **Export** opens **Export assembly**: the same formats, for the instances where they stand in the assembly — the selected ones, or every shown instance when nothing is selected.

- **STEP** — with the product tree, as Onshape writes it: the assembly is a product whose components are the instances (“Pin <1>”, “Pin <2>”…); each part is written once — with its name, color and exact geometry — and every instance places it; a [sub-assembly](assembly-subassemblies#subassemblies) is a product of its own inside. Other CAD systems open it as an assembly.
- **STL** — all instances as one mesh; **OBJ** and **3MF** — one object per instance.

An open [exploded view](assembly-exploded#exploded) does not affect the export: the instances are written where the assembly places them.

The file is named "Document — Assembly" (or after the instance when there is one), with the version's name as [for parts](#export-parts): "Document — Assembly 1 v3.step".

### Exporting one part from an assembly {#export-assembly-part}

Right-click a part in the **Instances** list or the graphics area and choose **Export part model**. You can pick a part inside a sub-assembly. The dialog offers STEP, STL, OBJ, and 3MF. The file contains the part in the selected instance's configuration, in the source Part Studio's coordinate system.

## Exporting a sketch to DXF {#export-dxf}

Right-click a sketch in the [feature list](feature-list) → **Export DXF**. Construction geometry is saved with a separate line style. The file units are millimeters (or inches if they are the document units).

## Drawings {#drawings}

Drawing sheets are exported to **PDF**, **SVG**, and **DXF** with the **Export** button on the drawing toolbar. See [Drawings](drawings).

## Import {#import}

- **STEP** and **STL** files are imported into a Part Studio with the [Import](import) feature. Imported bodies become parts and can be used in subsequent features.
- Use **Import project** on the documents page to open `.webcad` or `.webcad.json`. See [Documents and tabs](documents#project-files).

> **Limitation.** Other formats (IGES, Parasolid, native formats of other CAD systems) are not supported yet.
