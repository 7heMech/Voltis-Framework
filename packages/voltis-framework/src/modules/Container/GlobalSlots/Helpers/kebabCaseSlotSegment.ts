/**
 * The ONE definition of slot-key segment normalisation, shared by
 * `GlobalServiceSlot.forFacade` (runtime) and the `create:facade`
 * generator (generation-time pre-pass): non-alphanumeric runs collapse
 * to single dashes, camelCase humps split (`"CartTotals"` →
 * `"cart-totals"`), and the result is lowercased.
 *
 * Sharing the algorithm is load-bearing. The generator pre-kebabs the
 * module segment so the emitted literal is always quotable, and only an
 * identical algorithm keeps that pre-pass idempotent under `forFacade`'s
 * own normalisation — a divergent pre-pass would silently derive a
 * different slot key for generated output than the same names
 * hand-written.
 */
export function kebabCaseSlotSegment(segment: string): string
{
    return segment
        .split(/[^A-Za-z0-9]+/)
        .filter((part) => part.length > 0)
        .map((part) => part.replace(/([a-z0-9])([A-Z])/g, "$1-$2"))
        .join("-")
        .toLowerCase();
}
