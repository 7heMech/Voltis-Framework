/**
 * One of the files a queue supervisor keeps in `storage/framework/` while
 * it runs: its lock, `queue.pid`, or its status file, `queue.status.json`.
 */
export type QueueInstanceFile = "lock" | "status-file";

/**
 * Why the path of one of the queue supervisor's instance files cannot be
 * used:
 *
 * - `not-a-file`: something other than a regular file is at the path, such
 *   as a directory; `found` names it, as "a directory" or "a named pipe".
 * - `unreadable`: the filesystem refused to read the path, for the reason
 *   it gave, such as a permission it denied.
 */
export type QueueInstanceFileProblem =
    | { readonly problem: "not-a-file"; readonly found: string }
    | { readonly problem: "unreadable"; readonly reason: string };
