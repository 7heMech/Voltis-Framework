import { DatabaseError } from "@voltis/modules/Database/Errors/DatabaseError";

/**
 * Why the boot-time check aborted the boot: the connection did not
 * answer under `bootCheck: "require"`, or it answered from a server
 * below the supported version floor — which aborts in every mode that
 * runs the check, `"warn"` and `"require"` alike.
 */
export type BootCheckFailureReason = "unreachable" | "unsupported";

/**
 * Thrown from `DatabaseFrameworkModule.boot` when the boot-time check
 * aborts the boot before the server accepts traffic: a connection
 * unreachable under `bootCheck: "require"` (under `"warn"`, the
 * default, the same failure is a boot-output line plus a
 * `Database`-channel warning, never this error — reachability is
 * environment, and only `"require"` promotes it), or a server below
 * the version floor, which aborts under `"warn"` and `"require"`
 * alike — the floor is a compatibility contract, and only `"off"`
 * skips the probe that finds it.
 */
export class DatabaseBootCheckFailedError extends DatabaseError
{
    public static override readonly displayName: string = "DatabaseBootCheckFailedError";

    public override readonly code = "database-boot-check-failed" as const;
    public readonly connectionName: string;
    public readonly reason: BootCheckFailureReason;

    public constructor(
        connectionName: string,
        reason: BootCheckFailureReason,
        failureDetail: string | null,
        options?: { cause?: unknown }
    )
    {
        // The detail is usually a full sentence of its own; trimming one
        // trailing full stop keeps the composed message from reading "…..".
        const trimmedDetail = failureDetail === null ? null : failureDetail.replace(/\.$/, "");
        const detailClause = trimmedDetail === null ? "" : `: ${trimmedDetail}`;

        super(
            reason === "unreachable"
                ? `The boot-time database check failed for connection '${connectionName}'${detailClause}. ` +
                    `'database.bootCheck' is "require", so the boot aborts while this connection is unreachable — ` +
                    `fix the target, or relax bootCheck to "warn" if the app must boot without it.`
                : `The boot-time database check found connection '${connectionName}' on an unsupported server${detailClause}. ` +
                    `The version floor is a compatibility contract, so the boot aborts under every 'database.bootCheck' mode ` +
                    `that runs the check, "warn" and "require" alike — upgrade the server, or point the connection at a ` +
                    `supported one.`,
            options
        );
        this.name = "DatabaseBootCheckFailedError";
        this.connectionName = connectionName;
        this.reason = reason;
    }
}
