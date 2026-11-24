import type { Instant } from "@voltis/modules/DateTime/Instant";

/**
 * What a `LocalFile` found on disk when it was asked: a regular file, with
 * its size and the time it was last modified, or nothing that can be
 * served, which covers a path with no file, a directory and a symbolic
 * link.
 */
export type LocalFileDescription =
    | { readonly outcome: "found"; readonly sizeInBytes: number; readonly modifiedAt: Instant }
    | { readonly outcome: "missing" };
