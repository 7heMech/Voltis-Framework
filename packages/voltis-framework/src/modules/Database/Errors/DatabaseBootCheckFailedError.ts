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
        super(
            `The boot-time database check failed for connection '${connectionName}'` +
            `${failureDetail === null ? "" : `: ${failureDetail}`}. ` +
            `'database.bootCheck' is "require", so the boot aborts while this ` +
            `connection is unreachable — fix the target, or relax bootCheck to ` +
            `"warn" if the app must boot without it.`,
            options
        );
        this.name = "DatabaseBootCheckFailedError";
        this.connectionName = connectionName;
    }
}
