#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
test "$(wasm-bindgen --version)" = 'wasm-bindgen 0.2.100'
target="${CARGO_TARGET_DIR:-$PWD/kernel/target}"
cargo build --locked --manifest-path kernel/Cargo.toml --release --target wasm32-unknown-unknown --target-dir "$target"
wasm-bindgen --target web --out-dir app/wasm --out-name truck "$target/wasm32-unknown-unknown/release/webcad_truck_experiment.wasm"
