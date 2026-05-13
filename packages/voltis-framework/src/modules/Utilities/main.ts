// Userland-facing utilities — small, composable primitives that complement
// the rest of the framework without belonging to any specific module.
//
// First inhabitant: `Result`, a Rust-inspired typed return value for
// functions where failure is part of the API surface. See
// `docs/utilities/result.md` for when to reach for `Result` versus when
// to throw.

export { Result, OkResult, ErrorResult } from "@voltis/modules/Utilities/Result";
