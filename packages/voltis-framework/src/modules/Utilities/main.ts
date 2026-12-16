// Userland-facing utilities — small, composable value primitives that complement the framework
// without belonging to any specific module. Each is exported only from `voltis/utilities` and has
// its own page under `docs/utilities/`. Each utility lives in its own directory
// (`Utilities/<Name>/`), with an `Errors/` subdirectory for its typed errors.

// `Result` — a Rust-inspired typed return value for functions where failure is part of the API
// surface (config lookups, parsers, validators). See `docs/utilities/result.md` for when to reach
// for it versus when to throw.
export { Result, OkResult, ErrorResult } from "#voltis/modules/Utilities/Result/Result";

// `ByteSize` — turns IEC binary units into plain byte counts for any size setting
// (`http.maxBodySize`, route `.maxBodySize(...)`, log-rotation thresholds).
// See `docs/utilities/byte-size.md`.
export { ByteSize } from "#voltis/modules/Utilities/ByteSize/ByteSize";

// `StringLeafWalker` — applies a per-leaf function to every string in a nested plain-object / array
// structure (prototype-pollution safe, skips File / Date).
// See `docs/utilities/string-leaf-walker.md`.
export { StringLeafWalker } from "#voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";
export type { StringLeafTransform } from "#voltis/modules/Utilities/StringLeafWalker/Types/StringLeafTransform";
export type { StringLeafWalkOptions } from "#voltis/modules/Utilities/StringLeafWalker/Types/StringLeafWalkOptions";

// `PromiseSettlement` — bounded waiting on a promise ("did it settle within this window?") with
// leak-free timers and a deliberate choice of what a rejection means: `settledWithin` absorbs it,
// `fulfilledWithin` propagates it. See `docs/utilities/promise-settlement.md`.
export { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
export { InvalidSettlementTimeoutError } from "#voltis/modules/Utilities/PromiseSettlement/Errors/InvalidSettlementTimeoutError";

// `BracketKeyExpander` — expands flat bracket-notation keys (`user[name]`, `tags[]`) into a nested
// object / array structure (prototype-safe, with fail-loud depth / field limits), plus its typed
// errors. See `docs/utilities/bracket-key-expander.md`.
export { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
export type { BracketKeyExpanderOptions } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
export {
    KeyExpansionError,
    MaxNestingDepthExceededError,
    MaxFieldCountExceededError,
} from "#voltis/modules/Utilities/BracketKeyExpander/Errors/KeyExpansionError";

// `PrototypeSafeJson` — the one answer to JSON prototype pollution: `parse()` for untrusted text,
// `sanitise()` for structures a library already parsed. Own `__proto__` / `constructor.prototype`
// keys are rejected loudly by default, or stripped where stored data must stay readable.
// See `docs/utilities/prototype-safe-json.md`.
export { PrototypeSafeJson } from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
export type {
    DangerousKeyAction,
    PrototypeSafeJsonOptions,
} from "#voltis/modules/Utilities/PrototypeSafeJson/PrototypeSafeJson";
export { DangerousJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/DangerousJsonKeyError";
export { UnremovableJsonKeyError } from "#voltis/modules/Utilities/PrototypeSafeJson/Errors/UnremovableJsonKeyError";

// `PlainDataCodec` — the boundary data crosses into a JSON store and back: `encode()` refuses,
// naming where and why, anything a store could not hold or would change on the way back, and
// `decode()` rebuilds it prototype-safely. A module's own classes travel, or are refused, through a
// `PlainDataExtension`. See `docs/utilities/plain-data-codec.md`.
export { PlainDataCodec } from "#voltis/modules/Utilities/PlainDataCodec/PlainDataCodec";
export { PlainDataError } from "#voltis/modules/Utilities/PlainDataCodec/Errors/PlainDataError";
export type { PlainDataClaim } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataClaim";
export type { PlainDataCodecOptions } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataCodecOptions";
export type { PlainDataExtension } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";
export type { PlainDataRefusalReason } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRefusalReason";
export type { PlainDataRestoration } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRestoration";
export type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";
