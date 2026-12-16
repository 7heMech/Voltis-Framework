import type { PackageBuildRecordContents } from "./PackageBuildRecordContents";

/**
 * Whether the built file waiting in a package's `dist/` folder is one a
 * release can publish, judged by `PackageBuildRecord` against the commit
 * being released:
 *
 * - `none`: no built file is waiting.
 * - `unrecorded`: a built file is waiting with no usable record of what
 *   it was built from, so it must be built again.
 * - `built-from-another-commit`: it was built from a commit other than
 *   the one being released.
 * - `built-with-uncommitted-changes`: it was built from that commit,
 *   while the package's files had changes no commit holds.
 * - `current`: it was built from that commit, with no uncommitted
 *   changes.
 */
export type BuiltPackageState =
    | { readonly state: "none" }
    | { readonly state: "unrecorded"; readonly archiveFileNames: readonly string[] }
    | { readonly state: "built-from-another-commit"; readonly record: PackageBuildRecordContents }
    | { readonly state: "built-with-uncommitted-changes"; readonly record: PackageBuildRecordContents }
    | { readonly state: "current"; readonly record: PackageBuildRecordContents };
