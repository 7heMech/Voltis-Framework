/**
 * The ONE definition of slot-key segment normalisation, applied by
 * `GlobalServiceSlot.forFacade` at runtime — generated and hand-written
 * facades both pass their names verbatim, and this normalises the two
 * spellings identically so they can never derive different keys.
 *
 * Unicode-aware by design: letters and numbers in any script survive
 * (`"Ökonomie"` → `"ökonomie"`), the input is NFC-normalised first so
 * composed and decomposed spellings of one name agree, camelCase humps
 * split (`"CartTotals"` → `"cart-totals"`), runs of anything that is
 * not a letter or number collapse to single dashes, and the result is
 * lowercased. An ASCII-only splitter would silently delete accented
 * letters and collide same-shape names — the hidden, surprising
 * normalisation the character-encoding rules prohibit.
 */
export function kebabCaseSlotSegment(segment: string): string
{
    return segment
        .normalize("NFC")
        .split(/[^\p{L}\p{N}]+/u)
        .filter((part) => part.length > 0)
        .map((part) => part.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1-$2"))
        .join("-")
        .toLowerCase();
}
