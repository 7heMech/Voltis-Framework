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
 * What a rotating transport knows of its live file once it has looked:
 * what its last look found, `file` being `null` when no file was at the
 * path, and when the file it writes was opened, for the strategy to judge by.
 */
export type ObservedLiveFileState = {
    readonly state: "observed";
    readonly file: ObservedLiveFile | null;
    readonly openTimestamp: Instant;

    /**
     * The file `openTimestamp` was judged for, or `null` when it was taken
     * at a look that found no file at the path. A file found there since may
     * be one this process created just after, or one another process created
     * later, after rotating, so `openTimestamp` does not tell when that file
     * was opened.
     */
    readonly openTimestampBelongsTo: FileIdentity | null;
};

/** What a rotating transport last knew of its live file: nothing yet, or what its last look found. */
export type LiveFileObservation = { readonly state: "unobserved" } | ObservedLiveFileState;
