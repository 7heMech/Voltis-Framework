/** A window frame's unit. */
export const FrameMode = {
    Rows: "rows",
    Range: "range",
} as const;

export type FrameMode = typeof FrameMode[keyof typeof FrameMode];
