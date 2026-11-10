import { closeSync, linkSync, openSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";

import { Clock } from "voltis/datetime";

import { fileSystemErrorCodeOf } from "@voltis/modules/Logging/Transports/Rotation/fileSystemErrorCodeOf";

/**
 * One process's claim on rotating a log file that several processes share:
 * a lock file beside the log, created only if absent (`wx`), so of the
 * processes that decide to rotate at once, one does and the rest skip.
 *
 * A holder that crashed leaves its lock behind. Once the lock is older than
 * the stale age it is set aside and taken: renamed away first, which only one
 * process can do, and put back if it turns out to be fresh after all. That
 * keeps a live holder's lock in nearly every case, but not all: when a fresh
 * lock is moved aside and another process creates one before it can be put
 * back, two processes hold the lock at once. The re-check of the live file
 * that every holder makes before it renames is what then keeps the second
 * holder from rotating again, unless both re-check before either renames.
 */
export class RotationLock
{
    public static readonly displayName: string = "RotationLock";

    private constructor(
        private readonly lockPath: string,
        private readonly lockDescriptor: number
    ) {}

    /** The lock, or `null` when another process holds it. */
    public static tryAcquire(lockPath: string, staleAfterMs: number): RotationLock | null
    {
        const createdLock = RotationLock.tryCreate(lockPath);

        if (createdLock !== null)
        {
            return createdLock;
        }

        if (RotationLock.isStale(lockPath, staleAfterMs) === false || RotationLock.setAsideStale(lockPath, staleAfterMs) === false)
        {
            return null;
        }

        return RotationLock.tryCreate(lockPath);
    }

    /**
     * When the lock held now was taken, crashed holders included, as its
     * modification time in epoch milliseconds, which tells one lock from the
     * next. `null` when no process holds it.
     */
    public static heldSince(lockPath: string): number | null
    {
        try
        {
            return statSync(lockPath).mtimeMs;
        }
        catch (statFailure)
        {
            if (fileSystemErrorCodeOf(statFailure) === "ENOENT")
            {
                return null;
            }

            throw statFailure;
        }
    }

    /** Lets the next rotation, by any process, take the lock. */
    public release(): void
    {
        closeSync(this.lockDescriptor);

        try
        {
            unlinkSync(this.lockPath);
        }
        catch (unlinkFailure)
        {
            // A holder judged stale had its lock set aside by another
            // process, which removed it: there is nothing left to release.
            if (fileSystemErrorCodeOf(unlinkFailure) !== "ENOENT")
            {
                throw unlinkFailure;
            }
        }
    }

    private static tryCreate(lockPath: string): RotationLock | null
    {
        let lockDescriptor: number;

        try
        {
            lockDescriptor = openSync(lockPath, "wx");
        }
        catch (createFailure)
        {
            if (fileSystemErrorCodeOf(createFailure) === "EEXIST")
            {
                return null;
            }

            throw createFailure;
        }

        const lock = new RotationLock(lockPath, lockDescriptor);

        try
        {
            // The holder's pid, for a person who finds a lock left behind.
            writeSync(lockDescriptor, `${process.pid}\n`);
        }
        catch (writeFailure)
        {
            lock.release();

            throw writeFailure;
        }

        return lock;
    }

    /** False for a lock released meanwhile, which the next rotation can simply take. */
    private static isStale(lockPath: string, staleAfterMs: number): boolean
    {
        try
        {
            return Clock.now().toEpochMilliseconds() - statSync(lockPath).mtimeMs > staleAfterMs;
        }
        catch (statFailure)
        {
            if (fileSystemErrorCodeOf(statFailure) === "ENOENT")
            {
                return false;
            }

            throw statFailure;
        }
    }

    /**
     * Moves a stale lock aside so it can be taken. False when another process
     * moved it first, or when the lock moved aside was a fresh one, created
     * after this process judged the old one stale, which goes back unless yet
     * another lock has been created since.
     */
    private static setAsideStale(lockPath: string, staleAfterMs: number): boolean
    {
        const asidePath = `${lockPath}.stale-${process.pid}-${Bun.randomUUIDv7().slice(-12)}`;

        try
        {
            renameSync(lockPath, asidePath);
        }
        catch (renameFailure)
        {
            if (fileSystemErrorCodeOf(renameFailure) === "ENOENT")
            {
                return false;
            }

            throw renameFailure;
        }

        const wasStale = RotationLock.isStale(asidePath, staleAfterMs);

        if (wasStale === false)
        {
            try
            {
                linkSync(asidePath, lockPath);
            }
            catch (restoreFailure)
            {
                // EEXIST: a lock has been created since, which stands, and
                // the one moved aside is not needed back.
                if (fileSystemErrorCodeOf(restoreFailure) !== "EEXIST")
                {
                    throw restoreFailure;
                }
            }
        }

        unlinkSync(asidePath);

        return wasStale;
    }
}
