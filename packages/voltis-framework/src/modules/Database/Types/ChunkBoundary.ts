/**
 * How a `chunk()` walk treats rows that appear beyond its cursor while
 * it runs (`chunk(size, { boundary })`).
 *
 *   Open   — the default: every batch is `key > last key`, so rows
 *            appearing beyond the cursor are picked up as the walk
 *            goes. Right for a drain loop; wrong for a consumer that
 *            inserts one row per row, whose walk never ends.
 *   Fixed  — the largest matching key is read once before the first
 *            batch and every batch adds `key <= boundary`, so the walk
 *            covers exactly the rows that existed when it started and
 *            terminates unconditionally.
 */
export const ChunkBoundary = {
    Open: "open",
    Fixed: "fixed",
} as const;

export type ChunkBoundary = typeof ChunkBoundary[keyof typeof ChunkBoundary];
