import type { ColumnFamily } from "@voltis/modules/Database/Schema/Types/ColumnFamily";

/** What one argument of `coalesce` / `greatest` / `least` contributes to the result type: an expression its own type, a plain value itself. */
export type AlternativeType<Alternative> = Alternative extends { readonly $type: infer Type } ? NonNullable<Type> : Alternative;

/** The aliases one such argument references — none for a plain value. */
export type AlternativeRefs<Alternative> = Alternative extends { readonly $refs: infer Refs extends string } ? Refs : never;

/** Whether one such argument can never be NULL: an expression by its own literal claim, a plain value unless its type admits `null`. */
type AlternativeNeverNull<Alternative> =
    Alternative extends { readonly $neverNull: true }
        ? true
        : Alternative extends { readonly $neverNull: boolean }
            ? false
            : null extends Alternative
                ? false
                : true;

/**
 * Whether the result can never be NULL. `coalesce`, `greatest` and
 * `least` all answer NULL only when EVERY argument is, so ONE argument
 * that never is settles it — a never-null expression, or a value whose
 * type excludes `null`. The runtime derives the same answer from the
 * arguments it is handed.
 */
export type AlternativesNeverNull<Alternatives extends readonly unknown[]> =
    true extends AlternativeNeverNull<Alternatives[number]> ? true : false;

/** The family the result carries: the expression arguments' families (usually one), or opaque when every argument is a plain value. */
export type AlternativeFamily<Alternatives extends readonly unknown[]> =
    [Extract<Alternatives[number], { readonly $family: ColumnFamily }>] extends [never]
        ? "opaque"
        : Extract<Alternatives[number], { readonly $family: ColumnFamily }>["$family"];
