// Userland-facing utilities — small, composable primitives that complement
// the rest of the framework without belonging to any specific module.
//
// `Result` is a Rust-inspired typed return value for functions where
// failure is part of the API surface — see `docs/utilities/result.md` for
// when to reach for it versus when to throw. `ByteSize` turns IEC binary
// units into plain byte counts for any size setting (`http.maxBodySize`,
// route `.maxBodySize(...)`, log-rotation thresholds) — see
// `docs/utilities/byte-size.md`. `StringLeafWalker` applies a per-leaf
// function to every string in a nested plain-object / array structure
// (prototype-pollution safe, skips File / Date) — see
// `docs/utilities/string-leaf-walker.md`. `BracketKeyExpander` expands flat
// bracket-notation keys (`user[name]`, `tags[]`) into a nested object / array
// structure — prototype-pollution safe, with fail-loud depth / field limits —
// see `docs/utilities/bracket-key-expander.md`.

export { Result, OkResult, ErrorResult } from "@voltis/modules/Utilities/Result";
export { ByteSize } from "@voltis/modules/Utilities/ByteSize";
export { StringLeafWalker } from "@voltis/modules/Utilities/StringLeafWalker";
export { BracketKeyExpander } from "@voltis/modules/Utilities/BracketKeyExpander";
export type { BracketKeyExpanderOptions } from "@voltis/modules/Utilities/BracketKeyExpander";
export {
    KeyExpansionError,
    MaxNestingDepthExceededError,
    MaxFieldCountExceededError,
} from "@voltis/modules/Utilities/KeyExpansionError";
