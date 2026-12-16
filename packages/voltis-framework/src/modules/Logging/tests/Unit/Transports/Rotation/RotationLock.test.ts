import {
    chmodSync,
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readFileSync,
    readdirSync,
    renameSync,
    statSync,
    unlinkSync,
    writeFileSync,
} from "node:fs";
import { basename, dirname, join as joinPath } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock } from "#voltis/modules/DateTime/Clock";
import { Instant } from "#voltis/modules/DateTime/Instant";
import type { LocalDate } from "#voltis/modules/DateTime/LocalDate";
import type { IanaTimeZone } from "#voltis/modules/DateTime/Types/IanaTimeZone";
import type { ZonedDateTime } from "#voltis/modules/DateTime/ZonedDateTime";
import { RotationLockSetAsideError } from "#voltis/modules/Logging/Errors/RotationLockSetAsideError";
import { RotationLock } from "#voltis/modules/Logging/Transports/Rotation/RotationLock";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { FileStamps } from "#voltis/modules/Testing/Internal/FileSystem/FileStamps";
import { createTempLogDirectory, removeTempLogDirectory } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

// Permission bits do not stop the superuser from renaming or removing a file.
const unprivilegedTest = test.skipIf(process.getuid?.() === 0);

const UTC_ZONE = "UTC" as IanaTimeZone;

/** The stale age these cases pass to the lock: the one the rotating transport passes. */
const STALE_AFTER_MS = 30_000;

/**
 * When the crashed or live holder in a case took its lock: a whole second,
 * so the modification time a file system stores for it is exact.
 */
const LOCK_TAKEN_AT = Instant.fromIso("2026-03-01T12:00:00.000Z");

/**
 * The framework clock a lock judges age by, read once per look: each
 * reading returns the next scripted instant (the last one repeats), and a
 * scripted step can run at a given reading. The step stands in for another
 * process acting between two of this process's looks at the lock, which no
 * other seam reaches.
 */
class ScriptedClock extends Clock
{
    private readingCount: number = 0;

    public constructor(
        private readonly instantsByReading: readonly Instant[],
        private readonly stepAtReading: { readonly reading: number; readonly runStep: () => void } | null = null
    )
    {
        super();
    }

    public get readings(): number
    {
        return this.readingCount;
    }

    public override now(): Instant
    {
        this.readingCount += 1;

        if (this.stepAtReading !== null && this.stepAtReading.reading === this.readingCount)
        {
            this.stepAtReading.runStep();
        }

        const scriptedInstant = this.instantsByReading[Math.min(this.readingCount, this.instantsByReading.length) - 1];

        if (scriptedInstant === undefined)
        {
            throw new Error("A ScriptedClock needs at least one instant.");
        }

        return scriptedInstant;
    }

    public override today(zone?: IanaTimeZone): LocalDate
    {
        return this.now().atZone(zone ?? UTC_ZONE).date;
    }

    public override zonedNow(zone?: IanaTimeZone): ZonedDateTime
    {
        return this.now().atZone(zone ?? UTC_ZONE);
    }
}

/**
 * A lock file another process left, with the content and modification time it
 * gave it.
 */
function writeLockOfAnotherProcess(lockPath: string, pidLine: string, takenAt: Instant): void
{
    writeFileSync(lockPath, pidLine, "utf8");
    FileStamps.setModifiedAt(lockPath, takenAt);
}

/**
 * A lock this process takes where no other process holds one; failing the
 * case when it cannot.
 */
function acquireUnheldLock(lockPath: string): RotationLock
{
    const lock = RotationLock.tryAcquire(lockPath, STALE_AFTER_MS);

    if (lock === null)
    {
        throw new Error(`Expected to take the unheld rotation lock at ${lockPath}, but it was held.`);
    }

    return lock;
}

/**
 * The file-system error `work` threw, by the two fields that say which call
 * failed and why.
 */
function fileSystemFailureOf(work: () => unknown): { readonly code: unknown; readonly syscall: unknown }
{
    const failure = FailureCapture.thrown(work, Error);

    return { code: Reflect.get(failure, "code"), syscall: Reflect.get(failure, "syscall") };
}

/**
 * How many descriptors this process has open, as `/dev/fd` lists them on
 * macOS and Linux alike.
 */
function openDescriptorCount(): number
{
    return readdirSync("/dev/fd").length;
}

describe("RotationLock", () => {
    let temporaryDirectory: string;
    let lockPath: string;

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory("voltis-rotation-lock-");
        lockPath = joinPath(temporaryDirectory, "app.log.rotating");
    });

    afterEach(() => {
        Clock.restore();
        chmodSync(temporaryDirectory, 0o755);
        removeTempLogDirectory(temporaryDirectory);
    });

    describe("taking the lock", () => {
        test("creates the lock file only while no process holds it, naming the holder's pid for a person who finds one left behind", () => {
            const lock = acquireUnheldLock(lockPath);

            expect(readFileSync(lockPath, "utf8")).toBe(`${process.pid}\n`);

            const identityWhileHeld = FileStamps.identityOf(lockPath);

            // Of the processes that decide to rotate at once, one takes the
            // lock and the rest skip: a second attempt finds it held.
            expect(RotationLock.tryAcquire(lockPath, STALE_AFTER_MS)).toBeNull();
            expect(FileStamps.identityOf(lockPath)).toBe(identityWhileHeld);

            lock.release();

            expect(existsSync(lockPath)).toBe(false);

            // The next rotation, by any process, can take it again.
            acquireUnheldLock(lockPath).release();
        });

        test("leaves another process's lock exactly as it found it while the lock is no older than the stale age", () => {
            // Exactly the stale age is not yet stale: a holder still inside
            // its allowance keeps its lock.
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT);
            const identityOfHeldLock = FileStamps.identityOf(lockPath);

            Clock.freeze(LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS }));

            expect(RotationLock.tryAcquire(lockPath, STALE_AFTER_MS)).toBeNull();
            expect(FileStamps.identityOf(lockPath)).toBe(identityOfHeldLock);
            expect(readFileSync(lockPath, "utf8")).toBe("4242\n");
            expect(readdirSync(temporaryDirectory)).toEqual(["app.log.rotating"]);
        });

        test("takes a lock older than the stale age, a crashed holder's, and leaves nothing set aside behind", () => {
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT);

            // One millisecond past the stale age.
            Clock.freeze(LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS + 1 }));

            const lock = RotationLock.tryAcquire(lockPath, STALE_AFTER_MS);

            // The lock at the path is this process's own. Its inode may be
            // the crashed lock's, freed a moment before, on a file system
            // that hands freed inodes out again, so its content tells.
            expect(lock).not.toBeNull();
            expect(readFileSync(lockPath, "utf8")).toBe(`${process.pid}\n`);
            expect(readdirSync(temporaryDirectory)).toEqual(["app.log.rotating"]);

            lock?.release();

            expect(readdirSync(temporaryDirectory)).toEqual([]);
        });

        test("never takes a lock whose modification time is ahead of the framework clock, as a host whose clock runs fast would leave", () => {
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT.plus({ hours: 1 }));

            Clock.freeze(LOCK_TAKEN_AT);

            expect(RotationLock.tryAcquire(lockPath, STALE_AFTER_MS)).toBeNull();
            expect(readFileSync(lockPath, "utf8")).toBe("4242\n");
        });

        test("puts back a lock it set aside that turns out to be fresh, so the live holder keeps the very file it created", () => {
            // The scripted clock makes the first look find the lock stale
            // and the look at the file moved aside find it fresh, as this
            // process finds it when another process replaced the stale lock
            // with its own between this process's look and its rename.
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT);
            const identityOfLiveHoldersLock = FileStamps.identityOf(lockPath);
            const clock = new ScriptedClock([
                LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS + 1 }),
                LOCK_TAKEN_AT,
            ]);

            Clock.bind(clock);

            expect(RotationLock.tryAcquire(lockPath, STALE_AFTER_MS)).toBeNull();

            // Both looks were made, so the lock really was moved aside and judged again.
            expect(clock.readings).toBe(2);
            expect(FileStamps.identityOf(lockPath)).toBe(identityOfLiveHoldersLock);
            expect(readFileSync(lockPath, "utf8")).toBe("4242\n");
            expect(readdirSync(temporaryDirectory)).toEqual(["app.log.rotating"]);
        });

        test("leaves standing a lock another process created while a fresh one was set aside, rather than putting the fresh one back over it", () => {
            // The step creates the other process's lock just after the
            // rename, before the look at the file moved aside.
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT);
            Clock.bind(new ScriptedClock(
                [LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS + 1 }), LOCK_TAKEN_AT],
                {
                    reading: 2,
                    runStep: function() {
                        writeFileSync(lockPath, "5151\n", "utf8");
                    },
                }
            ));

            expect(RotationLock.tryAcquire(lockPath, STALE_AFTER_MS)).toBeNull();
            expect(readFileSync(lockPath, "utf8")).toBe("5151\n");
            expect(readdirSync(temporaryDirectory)).toEqual(["app.log.rotating"]);
        });

        test("yields to a process that created its own lock after this one set a stale lock aside", () => {
            // The lock moved aside is stale at both looks, so it is removed,
            // but the other process's lock takes the path first.
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT);
            Clock.bind(new ScriptedClock(
                [LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS + 1 })],
                {
                    reading: 2,
                    runStep: function() {
                        writeFileSync(lockPath, "5151\n", "utf8");
                    },
                }
            ));

            expect(RotationLock.tryAcquire(lockPath, STALE_AFTER_MS)).toBeNull();
            expect(readFileSync(lockPath, "utf8")).toBe("5151\n");
            expect(readdirSync(temporaryDirectory)).toEqual(["app.log.rotating"]);
        });

        test("reports the lock held, without throwing, when its holder released it between the attempt to create one and the look at its age", () => {
            // The step removes the lock as the clock is read for its age,
            // just before the file is looked at.
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT);
            Clock.bind(new ScriptedClock(
                [LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS + 1 })],
                {
                    reading: 1,
                    runStep: function() {
                        unlinkSync(lockPath);
                    },
                }
            ));

            // The next rotation can simply take it; this one skips.
            expect(RotationLock.tryAcquire(lockPath, STALE_AFTER_MS)).toBeNull();
            expect(readdirSync(temporaryDirectory)).toEqual([]);
        });

        test("regression: a stale directory at the lock path, which can be moved aside but not removed, throws a RotationLockSetAsideError naming where it went, and leaves the lock path free for the next attempt", () => {
            // Only files are removed once set aside. The failure to remove a
            // directory escaped as a bare file-system error, which named
            // neither path, so the directory was left renamed beside the
            // log with nothing to say why.
            mkdirSync(lockPath);
            FileStamps.setModifiedAt(lockPath, LOCK_TAKEN_AT);
            Clock.freeze(LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS + 1 }));

            const failure = FailureCapture.thrown(() => RotationLock.tryAcquire(lockPath, STALE_AFTER_MS), RotationLockSetAsideError);
            const setAsideNames = readdirSync(temporaryDirectory).filter((fileName) => fileName.startsWith("app.log.rotating.stale-"));

            expect(failure.lockPath).toBe(lockPath);
            expect(setAsideNames).toEqual([basename(failure.setAsidePath)]);
            expect(dirname(failure.setAsidePath)).toBe(temporaryDirectory);
            expect(statSync(failure.setAsidePath).isDirectory()).toBe(true);
            expect(failure.message).toContain(`moved aside to ${failure.setAsidePath}`);
            expect(failure.message).toContain("removed by hand");

            // macOS refuses to unlink a directory with EPERM, Linux with EISDIR.
            expect(["EPERM", "EISDIR"]).toContain(Reflect.get(failure.cause as Error, "code"));
            expect(existsSync(lockPath)).toBe(false);

            acquireUnheldLock(lockPath).release();
        });

        unprivilegedTest("fails loud when a stale lock cannot be set aside, rather than reporting it held for ever", () => {
            writeLockOfAnotherProcess(lockPath, "4242\n", LOCK_TAKEN_AT);
            Clock.freeze(LOCK_TAKEN_AT.plus({ milliseconds: STALE_AFTER_MS + 1 }));
            chmodSync(temporaryDirectory, 0o555);

            const failure = fileSystemFailureOf(() => RotationLock.tryAcquire(lockPath, STALE_AFTER_MS));

            expect(failure.code).toBe("EACCES");
            expect(failure.syscall).toBe("rename");
        });

        test("fails loud when the lock cannot be created for a reason other than another holder, such as its directory missing", () => {
            const lockInMissingDirectory = joinPath(temporaryDirectory, "missing", "app.log.rotating");

            const failure = fileSystemFailureOf(() => RotationLock.tryAcquire(lockInMissingDirectory, STALE_AFTER_MS));

            expect(failure.code).toBe("ENOENT");
            expect(failure.syscall).toBe("open");
        });
    });

    describe("releasing the lock", () => {
        test("regression: a holder whose lock was set aside in the two-holder race leaves the next holder's lock in place", () => {
            // Two holders at once: the first's lock is moved aside by a
            // process that judged it stale, and a second holder creates its
            // own. The first releasing must not remove the second's lock,
            // or a third process could take the lock while the second is
            // still rotating. The lock files sit on one device, so only the
            // inode tells them apart.
            const firstHolder = acquireUnheldLock(lockPath);
            const asidePath = joinPath(temporaryDirectory, "app.log.rotating.stale-set-aside");

            renameSync(lockPath, asidePath);

            const secondHolder = acquireUnheldLock(lockPath);
            const identityOfSecondHoldersLock = FileStamps.identityOf(lockPath);

            firstHolder.release();

            expect(FileStamps.identityOf(lockPath)).toBe(identityOfSecondHoldersLock);
            expect(existsSync(asidePath)).toBe(true);

            secondHolder.release();

            expect(existsSync(lockPath)).toBe(false);
        });

        test("a holder whose lock another process removed releases without throwing and leaves a lock created at the path since", () => {
            const lock = acquireUnheldLock(lockPath);

            unlinkSync(lockPath);
            writeFileSync(lockPath, "999\n", "utf8");

            expect(() => lock.release()).not.toThrow();
            expect(readFileSync(lockPath, "utf8")).toBe("999\n");
        });

        test("a holder whose lock another process removed, with nothing created since, releases without throwing", () => {
            const lock = acquireUnheldLock(lockPath);

            unlinkSync(lockPath);

            expect(() => lock.release()).not.toThrow();
            expect(existsSync(lockPath)).toBe(false);
        });

        test("every release closes the lock's descriptor, whether it removed its file, found it set aside or found it gone", () => {
            // The descriptor stays open while the lock is held, so its inode
            // cannot be given to another file while it is compared. A
            // release that left it open would leak one descriptor for
            // every rotation a long-running process makes.
            const descriptorsBefore = openDescriptorCount();

            for (let cycle = 0; cycle < 10; cycle++)
            {
                acquireUnheldLock(lockPath).release();

                const setAsideLock = acquireUnheldLock(lockPath);

                renameSync(lockPath, joinPath(temporaryDirectory, `aside-${cycle}`));
                setAsideLock.release();

                const removedLock = acquireUnheldLock(lockPath);

                unlinkSync(lockPath);
                removedLock.release();
            }

            expect(openDescriptorCount()).toBe(descriptorsBefore);
        });

        unprivilegedTest("fails loud when its own lock cannot be removed for a reason other than it being gone, and still closes the descriptor", () => {
            const descriptorsBefore = openDescriptorCount();
            const lock = acquireUnheldLock(lockPath);

            chmodSync(temporaryDirectory, 0o555);

            const failure = fileSystemFailureOf(() => lock.release());

            expect(failure.code).toBe("EACCES");
            expect(failure.syscall).toBe("unlink");
            expect(existsSync(lockPath)).toBe(true);
            expect(openDescriptorCount()).toBe(descriptorsBefore);
        });
    });

    describe("telling one lock from the next", () => {
        test("reports when the lock held now was taken, as its modification time, and no time once it is released", () => {
            const lock = acquireUnheldLock(lockPath);

            FileStamps.setModifiedAt(lockPath, LOCK_TAKEN_AT);

            expect(RotationLock.heldSince(lockPath)).toBe(LOCK_TAKEN_AT.toEpochMilliseconds());

            lock.release();

            expect(RotationLock.heldSince(lockPath)).toBeNull();
        });

        test("fails loud when the lock's path cannot be looked at for a reason other than no lock, such as a file where its directory should be", () => {
            const fileWhereDirectoryShouldBe = joinPath(temporaryDirectory, "not-a-directory");

            closeSync(openSync(fileWhereDirectoryShouldBe, "w"));

            const failure = fileSystemFailureOf(() => RotationLock.heldSince(joinPath(fileWhereDirectoryShouldBe, "app.log.rotating")));

            expect(failure.code).toBe("ENOTDIR");
        });
    });
});
