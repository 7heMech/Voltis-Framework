// Userland-facing utilities — small, composable primitives that complement
// the rest of the framework without belonging to any specific module.
//
// `Result` is a Rust-inspired typed return value for functions where
// failure is part of the API surface — see `docs/utilities/result.md` for
// when to reach for it versus when to throw. `ByteSize` turns IEC binary
// units into plain byte counts for any size setting (`http.maxBodySize`,
// route `.maxBodySize(...)`, log-rotation thresholds) — see
// `docs/utilities/byte-size.md`.

export { Result, OkResult, ErrorResult } from "@voltis/modules/Utilities/Result";
export { ByteSize } from "@voltis/modules/Utilities/ByteSize";
