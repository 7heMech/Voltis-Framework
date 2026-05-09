/**
 * Cross-field refinement registered on a `SchemaValidator` via `.refine(...)`.
 *
 * Refinements are the escape hatch for whole-shape constraints that can't
 * be expressed as a comparison between two specific fields. The primary
 * cross-field mechanism is `v.ref(...)`; refinements only fire after all
 * individual fields succeed and surface errors at a caller-chosen path
 * (or the schema root when `field` is omitted).
 */
export type SchemaRefinement<DataType> = {
    readonly predicate: (data: DataType) => boolean | Promise<boolean>;
    readonly failure: { readonly field?: string; readonly message: string };
};
