/**
 * How a select list names its items. The statement the driver runs
 * aliases them `c0`, `c1`, … (the projection map's keys); a statement
 * standing INSIDE another — a row source, a CTE, a spliced builder —
 * aliases them by output key, so the enclosing statement can reference
 * `"busy"."email"` rather than an internal alias it never sees.
 */
export const ProjectionAliasing = {
    Internal: "internal",
    OutputKey: "output-key",
} as const;

export type ProjectionAliasing = typeof ProjectionAliasing[keyof typeof ProjectionAliasing];
