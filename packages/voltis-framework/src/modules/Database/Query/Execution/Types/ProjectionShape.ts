/** How a statement's rows are keyed: flat by output key, or nested by source alias (a joined query with nothing selected). */
export const ProjectionShape = {
    Flat: "flat",
    Nested: "nested",
} as const;

export type ProjectionShape = typeof ProjectionShape[keyof typeof ProjectionShape];
