# WebCAD · Truck Lab

Read-only comparison, not a replacement for the WebCAD editor. The normal app,
storage, cloud sync, Service Worker and GitHub Pages workflow are unchanged.
Open a copy exported from WebCAD as `.webcad` or `.webcad.json`, choose a Part
Studio, and compare. The lab does not upload, store or resave the file.

## Full reference viewer and render timing
The tab picker includes every Part Studio and assembly in the archive. **Оба движка** opens independent results in the same scale; an executable Truck prefix is labeled and never used as a completed assembly source. **Полная
модель · OpenCascade** uses the regular WebCAD feature builder and its assembly
solver, including nested placement, configuration variants and visibility.
Select **Truck B-Rep** to rebuild supported assembly sources in Truck and place their
instances with the WebCAD assembly solver. Missing source bodies and unresolved
constraints are explicit; OpenCascade never supplies geometry to this mode. Missing parts, feature failures and unsolved mates are shown. The file
and measured results stay in memory and are not uploaded or saved.

**Замерить все вкладки** visits each model tab in the archive. It reports
geometry preparation, first completed WebGL frame (includes geometry buffer
setup/upload), median of three warm frames, and visible assembly leaves.
A series keeps its source cache, so assembly preparation can reuse the Part
Studio meshes, with separate cache labels for each engine. Do not use a
cached result and an uncached result to calculate an engine speed ratio. These are measurements on this browser/device, not time to
presentation on a physical display. The side-by-side Studio comparison has
separate frame times on both sides; the existing common-prefix limitations
still apply.

## Exact surfaces and STEP
In **Truck B-Rep**, the worker retains the Rust solid with its boundary faces,
edges, and curve/surface definitions. The canvas receives only a derived mesh.
The STEP download comes directly from the same retained solid, not from its
triangles. At this stage it is enabled only for solids built from extrusions.
Revolved and imported bodies, cap pockets, cap pads, and beveled pins retain exact boundaries in Truck, but their STEP re-export is
disabled instead of offering a file with unverified round-trip geometry. STEP
is also disabled for the Manifold mode and when the comparison fails.
If Truck built only a prefix, the download label and filename state exactly
how many steps it contains. STEP is geometry in millimetres, not WebCAD's
editable feature history, preserved names, or an assembled document.

## What the comparison supports

| WebCAD feature | Experimental coverage |
| --- | --- |
| Sketches, variables, planes | Lines, circular arcs, circles, ordinary constraints, expressions; standard, offset, mid- and line-angle planes; geometry-only mate-connector frames based on the origin or a known plane. Sketches on body faces, projected geometry, patterns and spline/text profiles are not supported. |
| Solid extrude | Blind, symmetric, two blind depths, numeric/plane starting offset, ending at a reference plane, and through-all cuts with a conservative extent computed from native bodies; no face-to-face, thin walls, surfaces or draft. |
| **Truck + Manifold (mesh)** | Explicitly opt-in. Truck builds extrusions, Manifold performs add/remove/intersect on closed triangle meshes and solid revolutions around an in-plane axis (touching is allowed, crossing is rejected); also supports standalone Boolean from explicit native body IDs and non-copy XYZ translations. Extrusion Boolean operations currently require one existing body with default scope. No B-Rep topology or exact CAD dimensions are promised by this mode. |
| Hole | Custom simple / counterbore cylinders from sketch points, through-all or flat-bottom blind, default scope. No tip cone, standards, tapped hole or countersink. |
| STEP (opt-in Rust build) | Read-only exact bodies in millimetre STEP, including explicit closed composite groups, rigid product occurrences and explicitly oriented cavity shells in otherwise standalone solids. Rejects ambiguous placements, mapped items, unverified body order and incomplete faces. The original importer validates periodic shell incidence. A second Rust reader (Monstertruck) uses explicit STEP trim curves for placed resources or when the first importer fails, and rejects missing faces. Only the derived display mesh is sent to the renderer. Verified planar trims use their exact boundary coordinates. An independently validated vertical prism uses its two actual caps and its exact straight or circular boundary curves for display, not the untrimmed extent of a cylindrical support surface. Independent resources are isolated so a bad resource does not hide unrelated geometry. No STEP colors or editable STEP assembly tree. |
| Exact prismatic cuts (Truck B-Rep) | Separate through-bores in a convex straight prism, concentric annular enlarge of an existing bore, one round blind opening from a cap, and separated straight rectangular shafts through a rectangular body. Touching, partially intersecting and ambiguous shapes still fail closed. |
| Closed composite parts (Truck B-Rep) | Already-built, unambiguous native bodies can be grouped under their composite ID without remeshing or fusing them. |
| Solid revolve (Truck B-Rep) | Full and partial rotations of a profile about an in-plane axis without touching or crossing the axis. Exact surfaces are retained. |
| Fillet and chamfer (Truck B-Rep) | Constant circular radius or equal-distance bevel along straight full-height edges immediately after one straight-sided solid extrusion, or along the full top rim of a coaxial circular solid. The latter uses an exact revolved outline for the union of connected coaxial disks. Also complete equal-distance bevels around either or both caps of straight rectangular pins, including an independently verified group of pins. Edges must match uniquely. Other rims, imported edges, compound blends and variable radii are not supported. |
| Other features | General native add/remove/intersect and edits on imported bodies are not supported. STL import, general fillet/chamfer, shell, sweep, loft, pattern, derived models, arbitrary transformations, geometric face/edge anchors and drawings are not supported. Ordinary WebCAD is unchanged. |

Both modes stop on the first unavailable step. The stand compares the prefix
that both can build without falling back to OpenCascade on the Truck side. It
shows a caught Truck geometry failure separately from missing feature support.
Matching bounds, body count, approximate volume and sampled section contour counts and positions are sanity checks, not a
proof of matching holes, face identities or topology. A full archive can be
read while only some Part Studios (or their prefixes) can be rebuilt.

**Build** with Node, Rust including the `wasm32-unknown-unknown` target, and
`wasm-bindgen` CLI **0.2.100** (download the release binary or run
`cargo install wasm-bindgen-cli --version 0.2.100 --locked`):

```sh
npm ci
rustup target add wasm32-unknown-unknown
TRUCK_CARGO_FEATURES=step-import bash experiments/truck/build.sh
npx vite build --config experiments/truck/vite.config.ts
python3 -m http.server 8186 --directory dist-truck
# http://localhost:8186/truck.html
```

A prebuilt `dist-truck` archive needs only a static HTTP server, not Rust or npm.
Do not open the HTML as a `file://` URL: WASM and workers are fetched as assets.

**Checks:** `cargo test --locked --manifest-path experiments/truck/kernel/Cargo.toml`,
`npx tsc --noEmit -p experiments/truck/tsconfig.json`, and
`npx vitest run experiments/truck/app/model.test.ts`.

**Studio rebuild timing** in **Truck B-Rep**: one untimed rebuild per engine,
then the median of five uncached rebuilds in alternating order. Both clocks
cover preparation through receipt of the display mesh on the page; initialization
and WebGL rendering are outside this measurement. OpenCascade still builds
additional editing metadata, so this measures each application's pipeline,
not identical kernel calls. No speed comparison is shown for unequal geometry
or a supported prefix. Assembly series timings include cache labels and are
not interchangeable with these uncached studio timings.

### Experimental cuts on imported solids

The experimental source branch accepts one unplaced STEP solid in millimetres
and a narrow subset of authored subtract extrusions: an axis-aligned rectangular
top trim of a prismatic region, optionally followed by a circular through-cut in
one flat wall. The cut extents come from the saved sketch and extrusion. If the
kernel cannot certify the geometry, it rejects the operation rather than skipping
it or replacing the exact model with triangles. This is not general STEP Boolean
support and does not change the production WebCAD kernel.
