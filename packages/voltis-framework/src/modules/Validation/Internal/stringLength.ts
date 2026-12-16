import { LengthUnit } from "#voltis/modules/Validation/LengthUnit";

/**
 * Single source of truth for "how long is this string" under the
 * three counting units defined by `LengthUnit`. The length rules in
 * `StringRules.ts` go through here rather than touching
 * `value.length` or `[...value].length` directly so the semantics
 * stay consistent and a future unit (e.g. `Bytes` for UTF-8 byte
 * counts) lands in one place.
 *
 * See `Validation/LengthUnit.ts` for the rationale behind each unit
 * and the trade-offs between them.
 */
export function countStringLength(value: string, unit: LengthUnit): number
{
    if (unit === LengthUnit.CodeUnits)
    {
        return value.length;
    }

    if (unit === LengthUnit.CodePoints)
    {
        // The string iterator emits one element per Unicode code
        // point (surrogate pairs are joined), which is the standard
        // way to count code points in JavaScript. Equivalent to
        // `[...value].length` but avoids materialising the
        // intermediate array.
        let count = 0;
        for (const _ of value)
        {
            count++;
        }
        return count;
    }

    if (unit === LengthUnit.Bytes)
    {
        return countUtf8Bytes(value);
    }

    // Graphemes — segment via the lazily-cached `Intl.Segmenter`.
    // Locale is left at the runtime default; grapheme segmentation
    // is overwhelmingly locale-independent (only a small set of
    // Indic clusters differ across locales, and the runtime default
    // is appropriate for general-purpose validation).
    return countGraphemes(value);
}

let cachedGraphemeSegmenter: Intl.Segmenter | null = null;

function countGraphemes(value: string): number
{
    if (cachedGraphemeSegmenter === null)
    {
        cachedGraphemeSegmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    }

    let count = 0;
    for (const _ of cachedGraphemeSegmenter.segment(value))
    {
        count++;
    }
    return count;
}

let cachedUtf8Encoder: TextEncoder | null = null;

function countUtf8Bytes(value: string): number
{
    // `TextEncoder` always emits UTF-8 (per the encoding spec) and
    // is available in every modern runtime (Node 11+, all browsers,
    // Bun). Cached at module level — the encoder itself is
    // stateless but instantiation isn't free, and validation runs
    // this on every request.
    if (cachedUtf8Encoder === null)
    {
        cachedUtf8Encoder = new TextEncoder();
    }

    return cachedUtf8Encoder.encode(value).length;
}
