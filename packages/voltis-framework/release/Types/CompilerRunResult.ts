/**
 * How one run of the TypeScript compiler ended. A failed run carries
 * what the compiler printed, one line per entry, as it wrote it.
 */
export type CompilerRunResult =
    | { readonly outcome: "succeeded" }
    | { readonly outcome: "failed"; readonly diagnostics: readonly string[] };
