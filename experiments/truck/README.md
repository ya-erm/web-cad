# WebCAD · Truck Lab

Read-only comparison, not a replacement for the WebCAD editor. The normal app,
storage, cloud sync, Service Worker and GitHub Pages workflow are unchanged.
Open a copy exported from WebCAD as `.webcad` or `.webcad.json`, choose a Part
Studio, and compare. The lab does not upload, store or resave the file.

## What the comparison supports

| WebCAD feature | Experimental coverage |
| --- | --- |
| Sketches, variables, planes | Lines, circular arcs, circles, ordinary constraints, expressions; standard, offset, mid- and line-angle planes; geometry-only mate-connector frames based on the origin or a known plane. Sketches on body faces, projected geometry, patterns and spline/text profiles are not supported. |
| Solid extrude | Blind, symmetric, two blind depths, numeric/plane starting offset, ending at a reference plane, and through-all cuts with a conservative extent computed from native bodies; no face-to-face, thin walls, surfaces or draft. |
| **Truck + Manifold (mesh)** | Explicitly opt-in. Truck builds extrusions, Manifold performs add/remove/intersect on closed triangle meshes and solid revolutions around an in-plane axis (touching is allowed, crossing is rejected); also supports standalone Boolean from explicit native body IDs and non-copy XYZ translations. Extrusion Boolean operations currently require one existing body with default scope. No B-Rep topology or exact CAD dimensions are promised by this mode. |
| Hole | Custom simple / counterbore cylinders from sketch points, through-all or flat-bottom blind, default scope. No tip cone, standards, tapped hole or countersink. |
| Other features | Native B-Rep revolve and Boolean, STEP/STL import, fillet, chamfer, shell, sweep, loft, pattern, derived models, arbitrary transformations, faces/edges as anchors, assembly constraints, assemblies, and drawings are not implemented in Truck Lab. Ordinary WebCAD is unchanged. |

Both modes stop on the first unavailable step. The stand compares the prefix
that both can build without falling back to OpenCascade on the Truck side. It
shows a caught Truck geometry failure separately from missing feature support.
Matching bounds, body count and approximate volume are sanity checks, not a
proof of matching holes, face identities or topology. A full archive can be
read while only some Part Studios (or their prefixes) can be rebuilt.

**Build** with Node, Rust including the `wasm32-unknown-unknown` target, and
`wasm-bindgen` CLI **0.2.100** (download the release binary or run
`cargo install wasm-bindgen-cli --version 0.2.100 --locked`):

```sh
npm ci
rustup target add wasm32-unknown-unknown
bash experiments/truck/build.sh
npx vite build --config experiments/truck/vite.config.ts
python3 -m http.server 8186 --directory dist-truck
# http://localhost:8186/truck.html
```

A prebuilt `dist-truck` archive needs only a static HTTP server, not Rust or npm.
Do not open the HTML as a `file://` URL: WASM and workers are fetched as assets.

**Checks:** `cargo test --locked --manifest-path experiments/truck/kernel/Cargo.toml`,
`npx tsc --noEmit -p experiments/truck/tsconfig.json`, and
`npx vitest run experiments/truck/app/model.test.ts`.

**Timing:** median of three uncached feature builds after one warm-up, excluding
initialization, transfers between workers and the page, and rendering. Truck
includes its TS sketch/command preparation, geometry and display triangles;
the existing OpenCascade worker also calculates edge/face metadata. These are
pipeline timings, not matched pure kernel calls. Check extents, triangles and
mesh volume and treat tiny models as a smoke test, not a performance verdict.
