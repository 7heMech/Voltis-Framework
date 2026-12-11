/**
 * How one build of the published package ended. `built` names the
 * finished file. `declarations-not-built` means the declaration build
 * failed over the files that ship, so no file was written, and carries
 * what the compiler printed, one line per entry.
 */
export type PackageBuildResult =
    | { readonly outcome: "built"; readonly archiveFilePath: string }
    | { readonly outcome: "declarations-not-built"; readonly diagnostics: readonly string[] };
