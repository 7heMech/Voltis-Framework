/** A window frame bound; `Preceding` / `Following` carry an offset. */
export const FrameBoundKind = {
    UnboundedPreceding: "unbounded preceding",
    Preceding: "preceding",
    CurrentRow: "current row",
    Following: "following",
    UnboundedFollowing: "unbounded following",
} as const;

export type FrameBoundKind = typeof FrameBoundKind[keyof typeof FrameBoundKind];
