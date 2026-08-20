import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Thrown from `DatabaseFrameworkModule.boot` when the boot-time
 * liveness ping fails under `bootCheck: "require"` — the boot
 * aborts before the server accepts traffic.
 *
 * Under `"warn"` (the default) the same failure is a boot-output line
 * plus a `Database`-channel warning, never this error: reachability is
 * environment, and only `"require"` promotes it to a boot failure.
 */
export class DatabaseBootCheckFailedError extends DatabaseError
{
    public static override readonly displayName: string = "DatabaseBootCheckFailedError";

    public override readonly code = "database-boot-check-failed" as const;
    public readonly connectionName: string;

    public constructor(connectionName: string, failureDetail: string | null, options?: { cause?: unknown })
    {
        // The detail is usually a full sentence of its own; trimming one
        // trailing full stop keeps the composed message from reading "…..".
        const trimmedDetail = failureDetail === null ? null : failureDetail.replace(/\.$/, "");

        super(
            `The boot-time database check failed for connection '${connectionName}'` +
            `${trimmedDetail === null ? "" : `: ${trimmedDetail}`}. ` +
            `'database.bootCheck' is "require", so the boot aborts while this ` +
            `connection is unreachable — fix the target, or relax bootCheck to ` +
            `"warn" if the app must boot without it.`,
            options
        );
        this.name = "DatabaseBootCheckFailedError";
        this.connectionName = connectionName;
    }
}
