import type { Instant } from "voltis/datetime";

/**
 * Which file a path or an open descriptor points at: the same identity means
 * the same file, whatever it has been renamed to since.
 */
export type FileIdentity = {
    readonly device: bigint;
    readonly inode: bigint;
};

/** The live log file as one look at its path found it. */
export type ObservedLiveFile = {
    readonly identity: FileIdentity;
    readonly sizeBytes: number;
    readonly modifiedAt: Instant;
};

/**
 * What a rotating transport last knew of its live file: nothing yet, or what
 * its last look found, `file` being `null` when no file was at the path, and
 * when the file it writes was opened, for the strategy to judge by.
 */
export type LiveFileObservation =
    | { readonly state: "unobserved" }
    | { readonly state: "observed"; readonly file: ObservedLiveFile | null; readonly openTimestamp: Instant };
