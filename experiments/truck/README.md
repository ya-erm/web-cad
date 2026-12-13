# WebCAD · Truck Lab

Read-only comparison, not a replacement for the WebCAD editor. The normal app,
storage, cloud sync, Service Worker and GitHub Pages workflow are unchanged.
Open a copy exported from WebCAD as `.webcad` or `.webcad.json`, choose a Part
Studio, and compare. The lab does not upload, store or resave the file.

**Implemented in Truck:** fresh solid extrusions from sketch regions on Top,
Front and Right, with exact lines and circular arcs (including circular holes),
blind or symmetric depth, numeric starting offsets and reverse direction. Sketch regions, constraints and
expressions reuse the existing TypeScript implementation; body creation and
meshing run in Truck 0.6.0 in its own WASM worker. Layout and topology references
are not migrated. Boolean operations, rounds, imported/derived solids, custom
planes, assemblies, drawings, and most other feature types are not implemented.
The lab lists blocked features and compares only the prefix before the first
unsupported one; it never mixes in OpenCascade to complete a Truck result.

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
