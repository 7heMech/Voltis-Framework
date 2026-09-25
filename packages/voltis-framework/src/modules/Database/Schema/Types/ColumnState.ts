/**
 * The phantom state a column declaration carries: its TypeScript cell
 * type and the flags the insert / update shapes and the null widening
 * read — nullable, defaulted, primary, and generated, a column whose
 * value the database computes and no write may name. Modifiers rewrite
 * one field at a time through `Override`; `Fresh` is every builder's
 * starting state. Type-only: nothing at runtime ever holds one.
 */
export type ColumnState = {
    readonly type: unknown;
    readonly nullable: boolean;
    readonly hasDefault: boolean;
    readonly primary: boolean;
    readonly generated: boolean;
};
