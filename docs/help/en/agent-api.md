# Agent API

The Agent API lets you create and modify WebCAD models programmatically, with declarative operations in JSON. It is used by AI agents (for example, Claude Code) and scripts: you can build a part from the terminal while the app is open in the browser, or without a browser at all.

## Features {#features}

- To delete a document tab, pass `[{"op":"deleteTab","name":"Part Studio 1"}]` to `run`. For duplicate names, use `id` instead of `name`. See `(await webcad.state()).tabs` for tabs and their dependencies. The last tab and tabs referenced by others cannot be deleted. Deleting the active tab opens the first remaining tab. Ctrl+Z restores the deleted tab.

- [Transform](transform) supports translation and rotation (`mode: "free"`), planar face alignment (`mode: "align"` with optional `offset: [x, y]` along the stationary face) and copying (`copy: true`).

- Operations: variables, sketches from shapes (rectangles, circles, lines, arcs, slots, polygons, points), extrude, revolve, fillets, chamfers, shells, holes (including [ISO standard](hole#standard) tapped ones), patterns (along a [curve](curve-pattern) too), mirror, [ribs](rib), [face edits](move-face), Boolean operations, planes, mate connectors, section view, and any other features with "raw" parameters.
- [Assemblies](assembly): create an assembly tab, insert parts and sub-assemblies ([flexible](assembly-subassemblies#flexible) ones too), place and fix instances, mate them (faces and edges found with the same queries), group them, add mate relations, make [exploded views](assembly-exploded) (instances moved and turned step by step). One call can build the parts and then assemble them.
- [Mate animation](assembly-motion#animate) as a query: where the moving instances are (placement and bounding box) at each frame of a mate's motion — say, to check that parts do not run into each other. The document does not change.
- [Derived](derived): bring in parts and sketches of another Part Studio of the document, of [another document](derived#documents) (its copy) or of a [version](derived#versions) (of this document or another one) and build on them (a sketch with Use projection, an extrude of a derived sketch's regions).
- [Configurations](configurations): set up a table of variants (feature parameters, sketch dimensions, disabled features, variables; list, checkbox and variable inputs), choose a variant and give an assembly instance a variant of its own.
- In a `view` operation, `partColors` sets the intensity of part colors from 0 to 100%.
- [Drawings](drawings): a sheet with a title block (custom or ГОСТ), the [standard views](drawings#views) of a part or an assembly at a scale that fits, projected views, [section and detail views](drawings#section), dimensions on the model's vertices and circles (they follow the model), hole callouts, notes, a [bill of materials with item numbers](drawings#bom); the sheet [exported](drawings#export) as PDF, SVG and DXF — in the browser and without it.
- [Versions and branches](versions): save a version, create a [branch](versions#branches) from a version, switch workspaces, merge a branch into the current one. Without a browser the versions are kept in the [project file](versions#file).
- Queries for faces, edges and parts by geometry ("top planar face", "edges parallel to Z").
- A model report: features and their errors, variables, parts with their bounding boxes, volume and area; for an assembly — its instances (placement and bounding box) and whether every mate holds.
- Screenshots of the graphics area (an assembly's exploded view too) and export (STL, STEP — an assembly with its product tree, project file, a drawing as PDF / SVG / DXF).
- All operations of one call are applied as **a single undo step** — you can undo them with `Ctrl+Z` in the app. Version operations are the exception: a version, a branch, a merge are made at once, in order, as in the Versions panel.

## How to run it {#usage}

In the WebCAD project folder:

```bash
npm run agent -- status                 # open WebCAD tabs
npm run agent -- create "Plate"         # new document in a tab
npm run agent -- run '[{"op":"sketch","shapes":[{"type":"rect","center":true,"w":40,"h":30}]},{"op":"extrude","depth":10}]'
npm run agent -- shot plate.png iso     # screenshot of the graphics area
npm run agent -- build ops.json --out model.webcad --stl model.stl        # without a browser
npm run agent -- run '[{"op":"drawing","of":"Part Studio 1"}]'           # a drawing with the standard views
npm run agent -- export pdf plate.pdf   # the drawing as a PDF
```

`build --doc` reads `.webcad` and `.webcad.json`. For `build --out` and `export webcad`, use the extension of the format you want. Pass an empty operation list (`[]`) to convert a project file.

On an open page, the same methods are available in the console as `window.webcad`.

## Cloud access and API tokens {#cloud}

Open the account menu → **API tokens…** to issue a token for an agent running without a browser: read only or read/write. The default lifetime is90 days, the maximum365 days, with up to 20active tokens. The value is shown only when issued; keep it in a protected store outside the project. After closing the dialog it cannot be retrieved again; issue another token instead. Revocation requires confirmation. Previously issued file URLs can remain valid for up to 10 minutes after revocation.

The CLI reads `WEBCAD_API_TOKEN` or a private `WEBCAD_API_TOKEN_FILE` with permissions 0600:

```bash
npm run agent -- cloud list
npm run agent -- cloud upload-file temp/model.webcad.json
npm run agent -- cloud download CLOUD_ID temp/downloaded.webcad.json
npm run agent -- cloud sync-file temp/model.webcad.json
```

`upload-file` creates a separate cloud copy. `download` requires `--overwrite` to replace an existing file. `sync-file` performs one pass: it stores the connection in an adjacent `.cloud.json`, uploads local-only changes or downloads cloud-only changes, and stops without replacing data when both sides changed. Named versions are included in the project. Keep the connection file to continue updating the same cloud document.

An authenticated tab exposes `webcad.cloudList()`, `cloudUpload()`, `cloudDownload()`, `cloudOpen()` and `cloudSync()`. The session stays in the browser. The CLI can attach to a selected production tab through an explicitly configured CDP endpoint (Node.js 22+). The complete contract, commands and conflict rules are in `docs/agent-api.md`.

## For developers {#reference}

The full reference of operations, queries and the report format is the `docs/agent-api.md` file in the WebCAD repository. It is intended for developers and agents, so it is not part of this help.

> **Note.** While a feature dialog or a sketch is open, changes through the Agent API are rejected — finish or cancel the edit.
