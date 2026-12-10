/**
 * How a Bun version stands against the range the framework supports:
 *
 * - `Supported`: inside the range.
 * - `BelowMinimum`: older than the range's first version. The framework
 *   relies on fixes that first version has, so the application does not
 *   boot.
 * - `AboveTested`: at or past the range's end. The framework was not
 *   tested on it, so the application boots with a warning.
 */
export const BunVersionSupport = {
    Supported: "supported",
    BelowMinimum: "below-minimum",
    AboveTested: "above-tested",
} as const;

export type BunVersionSupport = typeof BunVersionSupport[keyof typeof BunVersionSupport];
