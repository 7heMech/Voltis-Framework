/**
 * How one declaration check ended. `declarations-not-built` means the
 * declaration build itself failed, so nothing was checked against
 * them. `failed` means the declarations were built and a checked file
 * does not type-check against them. Both carry what the compiler
 * printed, one line per entry.
 */
export type DeclarationCheckResult =
    | { readonly outcome: "passed" }
    | { readonly outcome: "declarations-not-built"; readonly diagnostics: readonly string[] }
    | { readonly outcome: "failed"; readonly diagnostics: readonly string[] };
