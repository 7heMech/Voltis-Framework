import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";

/** What one argument of `coalesce` / `greatest` / `least` contributes to the result type: an expression its own type, a plain value itself. */
export type AlternativeType<Alternative> = Alternative extends { readonly $type: infer Type } ? NonNullable<Type> : Alternative;

/** The aliases one such argument references — none for a plain value. */
export type AlternativeRefs<Alternative> = Alternative extends { readonly $refs: infer Refs extends string } ? Refs : never;

/** The family the result carries: the expression arguments' families (usually one), or opaque when every argument is a plain value. */
export type AlternativeFamily<Alternatives extends readonly unknown[]> =
    [Extract<Alternatives[number], { readonly $family: ColumnFamily }>] extends [never]
        ? "opaque"
        : Extract<Alternatives[number], { readonly $family: ColumnFamily }>["$family"];
