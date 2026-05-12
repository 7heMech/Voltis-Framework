/**
 * Unit used by string length-style rules (`.min`, `.max`, `.size`)
 * to decide what "length" means.
 *
 * JavaScript's native `value.length` counts **UTF-16 code units**,
 * which is almost never what a user perceives as "length":
 *
 *  - Astral characters (emoji, mathematical symbols, many CJK
 *    extension code points) occupy a surrogate pair and count as 2
 *    code units. `"🙂".length === 2`. A `v.string().max(6)` rule
 *    that should accept four emoji silently rejects them.
 *  - Combining marks (`e` + U+0301 to render `é`) count as separate
 *    code points but render as a single user-perceived character.
 *  - Normalisation forms (`café` precomposed vs `café` decomposed)
 *    produce different code-unit AND code-point counts despite
 *    rendering identically.
 *
 * Four counting units cover the real use cases. Listed in the
 * order they're most often the "right" answer:
 *
 *  - **`CodePoints`** — Unicode code-point count. One emoji counts
 *    as 1. Matches modern DB character semantics (utf8mb4
 *    VARCHAR(N), Postgres `text`) and Laravel's `mb_strlen`
 *    default. The **default** for length rules — what most
 *    user-facing validation actually wants.
 *  - **`Graphemes`** — segments the string into user-perceived
 *    characters via `Intl.Segmenter`. `café` is 4 graphemes
 *    regardless of normalisation form; `e` + U+0301 is one
 *    grapheme; ZWJ-joined family emoji count as 1. The "what the
 *    user sees" semantic. Use this for social-post limits and
 *    anything where the rendered character is the unit that
 *    matters.
 *  - **`Bytes`** — UTF-8 byte length. The correct unit for
 *    enforcing storage/transport budgets — HTTP body limits,
 *    cookie/header size caps, JSON payload limits, byte-counting
 *    DB columns. One emoji is typically 4 bytes, so don't use this
 *    as a user-facing "characters" limit.
 *  - **`CodeUnits`** — raw `value.length` (UTF-16 code units).
 *    Fast and ASCII-correct but surprising for any text containing
 *    emoji. Provided for back-compat with code that's intentionally
 *    budgeting against the in-memory string representation.
 *
 * Set per-rule via the second argument to `.min/.max/.size`. Always
 * reference units through the `LengthUnit` namespace — that's the
 * canonical way to name a unit and keeps call sites self-documenting
 * across the codebase:
 *
 * ```ts
 * import { LengthUnit, v } from "voltis/validation";
 *
 * // Default — code points.
 * v.string().max(280);
 *
 * // Strict user-perceived length.
 * v.string().max(280, { lengthUnit: LengthUnit.Graphemes });
 *
 * // HTTP body budget.
 * v.string().max(64_000, { lengthUnit: LengthUnit.Bytes });
 *
 * // Legacy raw-length budget.
 * v.string().max(255, { lengthUnit: LengthUnit.CodeUnits });
 * ```
 */
export const LengthUnit = {
    CodePoints: "codePoints",
    Graphemes:  "graphemes",
    Bytes:      "bytes",
    CodeUnits:  "codeUnits",
} as const;

export type LengthUnit = typeof LengthUnit[keyof typeof LengthUnit];

/**
 * Options accepted by `.min`, `.max`, and `.size` on `StringField`
 * (and `.min` on `PasswordField`).
 *
 * Object form so future per-rule options (Unicode normalisation,
 * custom locale for graphemes, etc.) can land additively without
 * another method signature.
 */
export type LengthRuleOptions = {
    /**
     * Unit the length is counted in. Defaults to `LengthUnit.CodePoints`.
     */
    readonly lengthUnit?: LengthUnit;
};
