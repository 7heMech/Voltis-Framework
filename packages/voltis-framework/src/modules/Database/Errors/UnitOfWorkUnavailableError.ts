import { DatabaseError } from "#voltis/modules/Database/Errors/DatabaseError";
import type { UnitOfWorkOperation } from "#voltis/modules/Database/Types/UnitOfWorkOperation";
import type { UnitOfWorkUnavailableReason } from "#voltis/modules/Database/Types/UnitOfWorkUnavailableReason";

/**
 * The unit of work could not serve a call. It lives in a request scope:
 * one per HTTP request, one per console command run and one per job
 * attempt. Outside any scope, the calls that need its state are refused (`no-scope`):
 * staging and `unstage()`, `afterCommit()`, `versionOf()` and
 * `expectVersion()` — while `commit()`, `discard()` and `clear()` do
 * nothing there, and a repository read tracks nothing. Once the scope a
 * call belongs to has ended, every call is refused (`scope-ended`).
 */
export class UnitOfWorkUnavailableError extends DatabaseError
{
    public static override readonly displayName: string = "UnitOfWorkUnavailableError";

    public override readonly code = "database-unit-of-work-unavailable" as const;
    public readonly reason: UnitOfWorkUnavailableReason;

    /** The call that was refused, such as `stage()` or `commit()`. */
    public readonly operation: UnitOfWorkOperation;

    public constructor(reason: UnitOfWorkUnavailableReason, operation: UnitOfWorkOperation, options?: { cause?: unknown })
    {
        super(UnitOfWorkUnavailableError.messageFor(reason, operation), options);
        this.name = "UnitOfWorkUnavailableError";
        this.reason = reason;
        this.operation = operation;
    }

    private static messageFor(reason: UnitOfWorkUnavailableReason, operation: UnitOfWorkOperation): string
    {
        if (reason === "scope-ended")
        {
            return `${operation} ran after the request scope it belongs to had ended, or was still running when it ` +
                `ended: a promise or timer outlived the HTTP request, console command or job that started it, and that ` +
                `scope's unit of work is gone. Await the work before the handler, command or job returns.`;
        }

        return `${operation} needs the unit of work, which lives in a request scope, and no scope is active: this ` +
            `code runs outside any HTTP request, console command or job (a module's boot(), the serve process, or a ` +
            `command declaring runsInRequestScope = false). Run work outside a request through ` +
            `container.runInScope(...), which opens a scope of its own and ends it when the work settles.`;
    }
}
