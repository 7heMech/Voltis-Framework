import { LoggerError } from "#voltis/modules/Logging/Errors/LoggerError";

/**
 * Raised by `RotationLock` when the stale entry it moved aside from a
 * rotation lock path, so the lock could be taken, cannot then be removed:
 * a directory left at the lock path cannot be, since only files are
 * removed this way. The entry stays at `setAsidePath`, no longer at the
 * lock path, so the next rotation can take the lock.
 *
 * The rotating file transport reports it on stderr and writes the line it
 * was rotating for without rotating.
 */
export class RotationLockSetAsideError extends LoggerError
{
    public static readonly displayName: string = "RotationLockSetAsideError";

    public constructor(
        public readonly lockPath: string,
        public readonly setAsidePath: string,
        removalFailure: unknown
    )
    {
        super(
            `The entry at the rotation lock path ${lockPath} was older than the stale age, so it was moved aside to ` +
            `${setAsidePath}, but it could not be removed from there, as happens when it is a directory rather than ` +
            `a lock file. It stays at ${setAsidePath} until it is removed by hand.`,
            { cause: removalFailure }
        );
        this.name = "RotationLockSetAsideError";
    }
}
