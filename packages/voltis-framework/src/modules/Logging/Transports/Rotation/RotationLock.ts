import { closeSync, fstatSync, linkSync, lstatSync, openSync, renameSync, statSync, unlinkSync, writeSync } from "node:fs";

import { Clock } from "voltis/datetime";

import { RotationLockSetAsideError } from "@voltis/modules/Logging/Errors/RotationLockSetAsideError";
import { fileSystemErrorCodeOf } from "@voltis/modules/Logging/Transports/Rotation/fileSystemErrorCodeOf";
import type { FileIdentity } from "@voltis/modules/Logging/Transports/Types/LiveFileObservation";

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
 *
 * Releasing removes the lock file only while it is still the one this
 * process created, told apart by its device and inode, so a holder whose
 * lock was moved aside in that race never removes the other holder's. The
 * file stays open until then, so its inode cannot be given to another
 * file while it is compared. Between the comparison and the removal
 * another holder's lock can still take the path, but only if, in that
 * instant, one process sets this lock aside and another creates its own.
 */
export class RotationLock
{
    public static readonly displayName: string = "RotationLock";

    private constructor(
        private readonly lockPath: string,
        private readonly lockDescriptor: number,
        private readonly lockIdentity: FileIdentity
    ) {}

    /**
     * The lock, or `null` when another process holds it. Throws
     * {@link RotationLockSetAsideError} when a stale entry at the lock path
     * was moved aside but could not then be removed: it is no longer at the
     * lock path, so the next attempt can take the lock.
     */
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

    /**
     * Lets the next rotation, by any process, take the lock. A lock file
     * that is no longer this one, because another process set this one
     * aside and created its own, is left for its holder.
     */
    public release(): void
    {
        try
        {
            if (this.isStillThisLock())
            {
                unlinkSync(this.lockPath);
            }
        }
        catch (unlinkFailure)
        {
            // Set aside and removed by another process between the check
            // and the removal: there is nothing left to release.
            if (fileSystemErrorCodeOf(unlinkFailure) !== "ENOENT")
            {
                throw unlinkFailure;
            }
        }
        finally
        {
            closeSync(this.lockDescriptor);
        }
    }

    /**
     * Whether the file at the lock's path is the one this process created.
     * False once another process has set it aside, whether or not a lock
     * of its own has taken the path since.
     */
    private isStillThisLock(): boolean
    {
        let fileAtPath: FileIdentity;

        try
        {
            // Read as bigints: a file system whose inode numbers pass 2^53
            // would otherwise give two files the same identity.
            const stats = lstatSync(this.lockPath, { bigint: true });

            fileAtPath = { device: stats.dev, inode: stats.ino };
        }
        catch (statFailure)
        {
            if (fileSystemErrorCodeOf(statFailure) === "ENOENT")
            {
                return false;
            }

            throw statFailure;
        }

        return fileAtPath.device === this.lockIdentity.device && fileAtPath.inode === this.lockIdentity.inode;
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

        let lock: RotationLock;

        try
        {
            const stats = fstatSync(lockDescriptor, { bigint: true });

            lock = new RotationLock(lockPath, lockDescriptor, { device: stats.dev, inode: stats.ino });
        }
        catch (identityFailure)
        {
            // Without its identity the lock could never tell itself from
            // another's, so it is not used. Its file stays behind, as a
            // crashed holder's would, and is set aside once it is stale.
            closeSync(lockDescriptor);

            throw identityFailure;
        }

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
     * another lock has been created since. Either way the entry moved aside
     * is then removed.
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

        if (RotationLock.isStale(asidePath, staleAfterMs))
        {
            RotationLock.removeStaleSetAside(lockPath, asidePath);

            return true;
        }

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

        unlinkSync(asidePath);

        return false;
    }

    /**
     * Removes a stale entry {@link setAsideStale} moved aside. One that
     * cannot be removed, such as a directory left at the lock path, stays
     * where it was moved, and the error names that path, so it is never
     * left there unexplained.
     */
    private static removeStaleSetAside(lockPath: string, asidePath: string): void
    {
        try
        {
            unlinkSync(asidePath);
        }
        catch (removalFailure)
        {
            throw new RotationLockSetAsideError(lockPath, asidePath, removalFailure);
        }
    }
}
