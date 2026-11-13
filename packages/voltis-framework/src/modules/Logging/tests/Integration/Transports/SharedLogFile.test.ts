import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import type { Mock } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { JsonFormatter } from "@voltis/modules/Logging/Formatters/JsonFormatter";
import { RotatingFileTransport } from "@voltis/modules/Logging/Transports/RotatingFileTransport";
import { DailyRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/DailyRotationStrategy";
import { RotationLock } from "@voltis/modules/Logging/Transports/Rotation/RotationLock";
import type { RotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/RotationStrategy";
import { SizeRotationStrategy } from "@voltis/modules/Logging/Transports/Rotation/SizeRotationStrategy";
import { SharedLogControl } from "@voltis/modules/Logging/tests/fixtures/shared-log-file/SharedLogControl";
import { SharedLogLine } from "@voltis/modules/Logging/tests/fixtures/shared-log-file/SharedLogLine";
import { waitUntil } from "@voltis/modules/Testing/Internal/Database/LiveTestSupport";
import { FileStamps } from "@voltis/modules/Testing/Internal/FileSystem/FileStamps";
import {
    createTempLogDirectory,
    createTestLogRecord,
    removeTempLogDirectory,
} from "@voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { SubprocessApp } from "@voltis/modules/Testing/Internal/Process/SubprocessApp";
import { slowTestsEnabled } from "@voltis/modules/Testing/Internal/SlowTestGate";

const slowTest = test.skipIf(slowTestsEnabled() === false);

/** The writer every process in the real-process cases runs. */
const SHARED_LOG_WRITER_ROOT = fileURLToPath(new URL("../../fixtures/shared-log-file", import.meta.url));

/**
 * The day before and the day of each midnight these cases cross. The
 * framework clock is frozen in the past of the machine's own clock, so a
 * file a case writes gets a modification time later than the frozen now,
 * which the transport takes as now.
 */
const DAY_ONE_EVENING = Instant.fromIso("2026-03-01T22:00:00.000Z");
const DAY_ONE_LATE = Instant.fromIso("2026-03-01T23:00:00.000Z");
const DAY_TWO_JUST_AFTER_MIDNIGHT = Instant.fromIso("2026-03-02T00:00:01.000Z");

/**
 * A path a transport writes on: the async one most records take, or the sync
 * one `fatal()` takes.
 */
type WritePath = "async" | "sync";

/**
 * One line as the JSON formatter wrote it, or `null` for a line that is not
 * one whole record.
 */
type WrittenLine = { readonly ts: string; readonly message: string } | null;

function parseLine(line: string): WrittenLine
{
    try
    {
        const parsed: unknown = JSON.parse(line);
        const timestamp: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "ts") : undefined;
        const message: unknown = typeof parsed === "object" && parsed !== null ? Reflect.get(parsed, "message") : undefined;

        return typeof timestamp === "string" && typeof message === "string" ? { ts: timestamp, message: message } : null;
    }
    catch (parseFailure)
    {
        if (parseFailure instanceof SyntaxError)
        {
            return null;
        }

        throw parseFailure;
    }
}

/**
 * Every line of the file at `path`, in the order the file holds them; none
 * for a file that is not there.
 */
function writtenLinesOf(path: string): readonly WrittenLine[]
{
    if (existsSync(path) === false)
    {
        return [];
    }

    return readFileSync(path, "utf8").split("\n").filter((line) => line.length > 0).map(parseLine);
}

/** The messages of the file at `path`, in the order the file holds them. */
function messagesIn(path: string): readonly string[]
{
    return writtenLinesOf(path).map((writtenLine) => writtenLine?.message ?? "(not a whole record)");
}

/** The files in `directory`, sorted. */
function filesIn(directory: string): readonly string[]
{
    return readdirSync(directory).sort();
}

/**
 * A live file a process that ran before left, holding one line, last written
 * at `modifiedAt`.
 */
function writeEarlierLiveFile(livePath: string, message: string, modifiedAt: Instant): void
{
    writeFileSync(livePath, `${JSON.stringify({ ts: modifiedAt.toIso({ precision: "milliseconds" }), message: message })}\n`, "utf8");
    FileStamps.setModifiedAt(livePath, modifiedAt);
}

/**
 * The steady clock the transport times its checks of the live file and its
 * waits by, `performance.now()`, moved on when a case says: real time plus
 * an offset the case adds to. Real time keeps passing underneath, so a wait
 * for the disk still ends.
 */
class SteadyTime
{
    private offsetMs: number = 0;
    private readonly realPerformanceNow: () => number = performance.now.bind(performance);
    private performanceNowSpy: Mock<() => number> | null = null;

    public install(): void
    {
        const readSteadyTime = (): number => this.realPerformanceNow() + this.offsetMs;

        this.performanceNowSpy = spyOn(performance, "now").mockImplementation(readSteadyTime);
    }

    public advance(milliseconds: number): void
    {
        this.offsetMs += milliseconds;
    }

    public restore(): void
    {
        this.performanceNowSpy?.mockRestore();
        this.performanceNowSpy = null;
        this.offsetMs = 0;
    }
}

/**
 * Stands in for the sleeps a transport polls a held lock with, `Bun.sleep`
 * and `Bun.sleepSync`: each moves {@link SteadyTime} on by the time asked
 * for instead of waiting it out, and a step can run at the first one, as
 * another process finishing its rotation while this one sleeps.
 */
class PollingSleeps
{
    public readonly requestedSleepsMs: number[] = [];
    private stepAtFirstSleep: (() => void) | null = null;
    private sleepSpy: Mock<(milliseconds: number | Date) => Promise<void>> | null = null;
    private sleepSyncSpy: Mock<(milliseconds: number) => void> | null = null;

    public constructor(private readonly steadyTime: SteadyTime) {}

    public install(): void
    {
        const sleepWithoutWaiting = (milliseconds: number | Date): Promise<void> =>
        {
            this.recordSleep(typeof milliseconds === "number" ? milliseconds : 0);

            return Promise.resolve();
        };

        const sleepSyncWithoutWaiting = (milliseconds: number): void =>
        {
            this.recordSleep(milliseconds);
        };

        this.sleepSpy = spyOn(Bun, "sleep").mockImplementation(sleepWithoutWaiting);
        this.sleepSyncSpy = spyOn(Bun, "sleepSync").mockImplementation(sleepSyncWithoutWaiting);
    }

    public runAtFirstSleep(step: () => void): void
    {
        this.stepAtFirstSleep = step;
    }

    public restore(): void
    {
        this.sleepSpy?.mockRestore();
        this.sleepSyncSpy?.mockRestore();
        this.sleepSpy = null;
        this.sleepSyncSpy = null;
    }

    private recordSleep(milliseconds: number): void
    {
        this.requestedSleepsMs.push(milliseconds);
        this.steadyTime.advance(milliseconds);

        if (this.stepAtFirstSleep !== null)
        {
            const step = this.stepAtFirstSleep;

            this.stepAtFirstSleep = null;
            step();
        }
    }
}

describe("RotatingFileTransport sharing one log file", () => {
    let temporaryDirectory: string;
    let livePath: string;
    let lockPath: string;
    let openedTransports: RotatingFileTransport[];
    const steadyTime = new SteadyTime();
    let pollingSleeps: PollingSleeps;

    /** A transport over the shared live file, closed by the teardown. */
    function openTransport(rotationStrategy: RotationStrategy): RotatingFileTransport
    {
        const transport = new RotatingFileTransport({
            absolutePath: livePath,
            formatter: new JsonFormatter(),
            rotationStrategy: rotationStrategy,
        });

        openedTransports.push(transport);

        return transport;
    }

    /** Writes `message`, stamped with the framework clock's now, on `writePath`. */
    async function writeLine(transport: RotatingFileTransport, writePath: WritePath, message: string): Promise<void>
    {
        const record = createTestLogRecord({ message: message, timestamp: Clock.now() });

        if (writePath === "sync")
        {
            transport.handleSync(record);

            return;
        }

        await transport.handle(record);
    }

    /**
     * Waits until every message is in the file at `path`. An async write
     * has only reached the stream when it resolves, and a stream opens its
     * file a moment later, so a case that renames the file waits for its
     * lines first, as they would be on disk in any process that has been
     * writing for longer than a moment.
     */
    async function waitForMessagesOnDisk(path: string, messages: readonly string[]): Promise<void>
    {
        await waitUntil(
            () => messages.every((message) => messagesIn(path).includes(message)),
            `${JSON.stringify(messages)} are in ${path}`
        );
    }

    beforeEach(() => {
        temporaryDirectory = createTempLogDirectory("voltis-shared-log-");
        livePath = joinPath(temporaryDirectory, "app.log");
        lockPath = `${livePath}.rotating`;
        openedTransports = [];
        pollingSleeps = new PollingSleeps(steadyTime);
    });

    afterEach(async () => {
        pollingSleeps.restore();
        steadyTime.restore();
        Clock.restore();

        for (const transport of openedTransports)
        {
            await transport.close();
        }

        removeTempLogDirectory(temporaryDirectory);
    });

    describe("several transports in one process, each standing in for a process of its own", () => {
        // Two transports over one path share nothing but the file system,
        // the lock file and the live file's identity, exactly as two
        // processes do, so each case here is a deterministic model of the
        // processes the real-process cases below run.

        describe("one archive per rotation", () => {
            test.each([
                { rotatorPath: "async", followerPath: "async" },
                { rotatorPath: "async", followerPath: "sync" },
                { rotatorPath: "sync", followerPath: "async" },
                { rotatorPath: "sync", followerPath: "sync" },
            ] as const)("at midnight one archive is made, named for the day it holds, when the rotator writes on the $rotatorPath path and the follower on the $followerPath path", async ({ rotatorPath, followerPath }) => {
                // A follower that has only written on the sync path has no
                // open stream, so only the identity of the file at the path
                // can tell it another process has rotated.
                writeEarlierLiveFile(livePath, "opened", DAY_ONE_LATE);
                Clock.freeze(DAY_ONE_LATE);

                const rotator = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));
                const follower = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                await writeLine(rotator, rotatorPath, "rotator day one");
                await writeLine(follower, followerPath, "follower day one");
                await waitForMessagesOnDisk(livePath, ["rotator day one", "follower day one"]);

                Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);

                await writeLine(rotator, rotatorPath, "rotator day two");
                await writeLine(follower, followerPath, "follower day two");
                await rotator.close();
                await follower.close();

                const archivePath = joinPath(temporaryDirectory, "app-2026-03-01.log");

                expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-01.log", "app.log"]);
                expect([...messagesIn(archivePath)].sort()).toEqual(["follower day one", "opened", "rotator day one"]);
                expect([...messagesIn(livePath)].sort()).toEqual(["follower day two", "rotator day two"]);
            });

            test("retention keeps what maxFiles says across several midnights, with each transport taking a turn at rotating", async () => {
                // One archive per rotation is what lets maxFiles mean days:
                // were every process to make its own archive of each day,
                // two processes and maxFiles 2 would keep a single day.
                writeEarlierLiveFile(livePath, "opened", DAY_ONE_LATE);

                const first = openTransport(new DailyRotationStrategy({ maxFiles: 2 }));
                const second = openTransport(new DailyRotationStrategy({ maxFiles: 2 }));
                const days = ["2026-03-01", "2026-03-02", "2026-03-03", "2026-03-04", "2026-03-05"];

                for (const [dayIndex, day] of days.entries())
                {
                    Clock.freeze(Instant.fromIso(`${day}T00:00:01.000Z`));

                    const [rotator, follower] = dayIndex % 2 === 0 ? [first, second] : [second, first];

                    await writeLine(rotator, "async", `${day} from the rotator`);
                    await writeLine(follower, "async", `${day} from the follower`);
                    await waitForMessagesOnDisk(livePath, [`${day} from the rotator`, `${day} from the follower`]);
                }

                expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-03.log", "app-2026-03-04.log", "app.log"]);
                expect([...messagesIn(joinPath(temporaryDirectory, "app-2026-03-03.log"))].sort()).toEqual(["2026-03-03 from the follower", "2026-03-03 from the rotator"]);
                expect([...messagesIn(joinPath(temporaryDirectory, "app-2026-03-04.log"))].sort()).toEqual(["2026-03-04 from the follower", "2026-03-04 from the rotator"]);
                expect([...messagesIn(livePath)].sort()).toEqual(["2026-03-05 from the follower", "2026-03-05 from the rotator"]);
            });

            test("a size crossing both transports decide on is rotated once: the second finds under the lock that the file is no longer the one it decided about", async () => {
                // Each transport's own count runs past maxBytes, so both
                // decide to rotate; only the re-check under the lock keeps
                // the second from archiving the fresh file the first left.
                // The earlier file is large enough that both transports'
                // first looks see most of maxBytes, whatever the other has
                // written by then.
                writeEarlierLiveFile(livePath, `opened ${"x".repeat(2950)}`, DAY_ONE_LATE);
                Clock.freeze(DAY_ONE_LATE);

                const first = openTransport(new SizeRotationStrategy({ maxBytes: 4096, maxFiles: 0 }));
                const second = openTransport(new SizeRotationStrategy({ maxBytes: 4096, maxFiles: 0 }));
                const longLine = (label: string): string => `${label} ${"x".repeat(1100)}`;

                await writeLine(first, "async", "first one");
                await writeLine(second, "async", "second one");
                await writeLine(first, "async", longLine("first two"));
                await writeLine(second, "async", longLine("second two"));
                await waitForMessagesOnDisk(livePath, ["first one", "second one", longLine("first two"), longLine("second two")]);

                expect(filesIn(temporaryDirectory)).toEqual(["app.log"]);

                await writeLine(first, "async", "first after the crossing");
                await writeLine(second, "async", "second after the crossing");
                await first.close();
                await second.close();

                const archives = filesIn(temporaryDirectory).filter((fileName) => fileName !== "app.log");

                expect(archives).toHaveLength(1);
                expect(messagesIn(joinPath(temporaryDirectory, archives[0] ?? ""))).toHaveLength(5);
                expect([...messagesIn(livePath)].sort()).toEqual(["first after the crossing", "second after the crossing"]);
            });
        });

        describe("following another process's rotation", () => {
            test("a transport rotates by size on the bytes every process wrote, which it reads from the file at its next look, a second on", async () => {
                // Each transport's own count undercounts a shared file. The
                // first writes under half of maxBytes, the second as much
                // again; only the file's real size, read at the first's next
                // look, shows the crossing.
                steadyTime.install();
                Clock.freeze(DAY_ONE_LATE);

                const first = openTransport(new SizeRotationStrategy({ maxBytes: 4096, maxFiles: 0 }));
                const second = openTransport(new SizeRotationStrategy({ maxBytes: 4096, maxFiles: 0 }));
                const longLine = (label: string): string => `${label} ${"x".repeat(1300)}`;

                await writeLine(first, "async", longLine("first one"));
                await writeLine(second, "async", longLine("second one"));
                await writeLine(first, "async", longLine("first two"));
                await writeLine(second, "async", longLine("second two"));
                await waitForMessagesOnDisk(livePath, [longLine("first two"), longLine("second two")]);

                // Within the second, the first's own count is about 2.7 KB.
                await writeLine(first, "async", "first within the second");

                expect(filesIn(temporaryDirectory)).toEqual(["app.log"]);

                steadyTime.advance(1000);

                await writeLine(first, "async", "first a second later");
                await writeLine(second, "async", "second a second later");
                await first.close();
                await second.close();

                const archives = filesIn(temporaryDirectory).filter((fileName) => fileName !== "app.log");

                expect(archives).toHaveLength(1);
                expect(messagesIn(joinPath(temporaryDirectory, archives[0] ?? ""))).toContain("first within the second");
                expect([...messagesIn(livePath)].sort()).toEqual(["first a second later", "second a second later"]);
            });

            test("a file renamed away by another process or by logrotate is followed at the next look, a second on, and not before", async () => {
                // The look costs one stat a second, so a line written within
                // the second after the rename still lands in the renamed
                // file; the first line after the look lands in the new one.
                steadyTime.install();
                Clock.freeze(DAY_ONE_LATE);

                const transport = openTransport(new SizeRotationStrategy({ maxBytes: 1024 * 1024, maxFiles: 0 }));
                const renamedPath = joinPath(temporaryDirectory, "app.log.1");

                await writeLine(transport, "async", "before the rename");
                await waitForMessagesOnDisk(livePath, ["before the rename"]);

                renameSync(livePath, renamedPath);
                steadyTime.advance(900);

                await writeLine(transport, "async", "within the second");

                steadyTime.advance(100);

                await writeLine(transport, "async", "after the next look");
                await transport.close();

                expect(messagesIn(renamedPath)).toEqual(["before the rename", "within the second"]);
                expect(messagesIn(livePath)).toEqual(["after the next look"]);
            });
        });

        describe("a file left from an earlier day", () => {
            test.each(["async", "sync"] as const)("a restart just after midnight archives yesterday's file at its first write on the %s path, under yesterday's date", async (writePath) => {
                // The open time comes from the file's own modification time,
                // not from when the process started, so yesterday's lines go
                // into yesterday's archive rather than being carried into
                // today's.
                writeEarlierLiveFile(livePath, "from yesterday", DAY_ONE_EVENING);
                Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);

                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                await writeLine(transport, writePath, "first line today");
                await transport.close();

                expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-01.log", "app.log"]);
                expect(messagesIn(joinPath(temporaryDirectory, "app-2026-03-01.log"))).toEqual(["from yesterday"]);
                expect(messagesIn(livePath)).toEqual(["first line today"]);
            });

            test("an empty file left from yesterday is written into, since it holds no line of yesterday to archive", async () => {
                writeFileSync(livePath, "", "utf8");
                FileStamps.setModifiedAt(livePath, DAY_ONE_EVENING);
                Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);

                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                await writeLine(transport, "async", "first line today");
                await transport.close();

                expect(filesIn(temporaryDirectory)).toEqual(["app.log"]);
                expect(messagesIn(livePath)).toEqual(["first line today"]);
            });

            test("a modification time later than now is taken as now, so the file is not archived under a day still to come", async () => {
                // A file system whose clock runs ahead of this process's: no
                // file was opened in the future, so the transport goes by
                // its own clock, and the archive is named for the day the
                // transport saw the file open.
                writeEarlierLiveFile(livePath, "from a fast clock", Instant.fromIso("2026-03-05T09:00:00.000Z"));
                Clock.freeze(DAY_ONE_LATE);

                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                await writeLine(transport, "async", "day one");

                expect(filesIn(temporaryDirectory)).toEqual(["app.log"]);

                Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);

                await writeLine(transport, "async", "day two");
                await transport.close();

                expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-01.log", "app.log"]);
                expect(messagesIn(joinPath(temporaryDirectory, "app-2026-03-01.log"))).toEqual(["from a fast clock", "day one"]);
                expect(messagesIn(livePath)).toEqual(["day two"]);
            });
        });

        describe("the rotation lock", () => {
            test.each(["async", "sync"] as const)("a rotation in progress elsewhere is waited for on the %s path and followed, so no line of the new day lands in the archive", async (writePath) => {
                // Another process holds the lock and is renaming the file;
                // it finishes while this transport sleeps between looks at
                // the lock. The transport has a stream open on the file
                // being archived, which it must leave for the new one.
                writeEarlierLiveFile(livePath, "from yesterday", DAY_ONE_EVENING);
                Clock.freeze(DAY_ONE_LATE);

                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                await writeLine(transport, "async", "late yesterday");
                await waitForMessagesOnDisk(livePath, ["late yesterday"]);

                Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);
                steadyTime.install();
                pollingSleeps.install();

                const holdersLock = RotationLock.tryAcquire(lockPath, 30_000);
                const archivePath = joinPath(temporaryDirectory, "app-2026-03-01.log");

                expect(holdersLock).not.toBeNull();

                pollingSleeps.runAtFirstSleep(function() {
                    renameSync(livePath, archivePath);
                    holdersLock?.release();
                });

                await writeLine(transport, writePath, "first line today");
                await writeLine(transport, "async", "second line today");
                await transport.close();

                expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-01.log", "app.log"]);
                expect(messagesIn(archivePath)).toEqual(["from yesterday", "late yesterday"]);
                expect(messagesIn(livePath)).toEqual(["first line today", "second line today"]);

                // It stopped waiting at its first look after the release.
                expect(pollingSleeps.requestedSleepsMs).toHaveLength(1);
            });

            test.each(["async", "sync"] as const)("a stuck lock is waited on once, for 250 ms, on the %s path, and the transport then writes on into the live file", async (writePath) => {
                // A rotation is a rename and a prune, so a lock held past the
                // wait is stuck, and waiting on it at every write would slow
                // every write. Real time: the wait is the transport's own.
                writeEarlierLiveFile(livePath, "from yesterday", DAY_ONE_EVENING);
                Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);
                writeFileSync(lockPath, "4242\n", "utf8");
                FileStamps.setModifiedAt(lockPath, DAY_TWO_JUST_AFTER_MIDNIGHT.minus({ seconds: 1 }));

                const identityOfStuckLock = FileStamps.identityOf(lockPath);
                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                const firstWriteStartedAt = performance.now();

                await writeLine(transport, writePath, "first line today");

                const firstWriteMs = performance.now() - firstWriteStartedAt;
                const secondWriteStartedAt = performance.now();

                await writeLine(transport, writePath, "second line today");

                const secondWriteMs = performance.now() - secondWriteStartedAt;

                await transport.close();

                expect(firstWriteMs).toBeGreaterThanOrEqual(250);
                expect(firstWriteMs).toBeLessThan(1000);
                expect(secondWriteMs).toBeLessThan(250);
                expect(filesIn(temporaryDirectory)).toEqual(["app.log", "app.log.rotating"]);
                expect(messagesIn(livePath)).toEqual(["from yesterday", "first line today", "second line today"]);
                expect(FileStamps.identityOf(lockPath)).toBe(identityOfStuckLock);
                expect(readFileSync(lockPath, "utf8")).toBe("4242\n");
            });

            test("a different stuck lock, told apart by when it was taken, is waited on again, for 250 ms of the transport's steady time", async () => {
                writeEarlierLiveFile(livePath, "from yesterday", DAY_ONE_EVENING);
                Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);
                steadyTime.install();
                pollingSleeps.install();
                writeFileSync(lockPath, "4242\n", "utf8");
                FileStamps.setModifiedAt(lockPath, DAY_TWO_JUST_AFTER_MIDNIGHT.minus({ seconds: 2 }));

                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                /**
                 * How long `writeLine` took in the transport's steady time,
                 * and how many times it slept.
                 */
                const timedWrite = async (message: string): Promise<{ readonly steadyMs: number; readonly sleeps: number }> =>
                {
                    const sleepsBefore = pollingSleeps.requestedSleepsMs.length;
                    const startedAt = performance.now();

                    await writeLine(transport, "async", message);

                    return { steadyMs: performance.now() - startedAt, sleeps: pollingSleeps.requestedSleepsMs.length - sleepsBefore };
                };

                const onTheFirstLock = await timedWrite("first line today");
                const againOnTheFirstLock = await timedWrite("second line today");

                unlinkSync(lockPath);
                writeFileSync(lockPath, "5151\n", "utf8");
                FileStamps.setModifiedAt(lockPath, DAY_TWO_JUST_AFTER_MIDNIGHT.minus({ seconds: 1 }));

                const onTheSecondLock = await timedWrite("third line today");

                expect(onTheFirstLock.steadyMs).toBeGreaterThanOrEqual(250);
                expect(onTheFirstLock.steadyMs).toBeLessThan(300);
                expect(againOnTheFirstLock.sleeps).toBe(0);
                expect(onTheSecondLock.steadyMs).toBeGreaterThanOrEqual(250);
                expect(onTheSecondLock.sleeps).toBeGreaterThan(0);
                expect(filesIn(temporaryDirectory)).toEqual(["app.log", "app.log.rotating"]);
            });

            test("a lock a crashed holder left, older than 30 seconds by the framework clock, is set aside and taken, and the rotation goes ahead", async () => {
                writeEarlierLiveFile(livePath, "from yesterday", DAY_ONE_EVENING);
                writeFileSync(lockPath, "4242\n", "utf8");
                FileStamps.setModifiedAt(lockPath, Instant.fromIso("2026-03-02T00:00:00.000Z"));
                Clock.freeze(Instant.fromIso("2026-03-02T00:00:30.001Z"));

                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                await writeLine(transport, "async", "first line today");
                await transport.close();

                expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-01.log", "app.log"]);
                expect(messagesIn(joinPath(temporaryDirectory, "app-2026-03-01.log"))).toEqual(["from yesterday"]);
                expect(messagesIn(livePath)).toEqual(["first line today"]);
            });

            test("a lock exactly 30 seconds old by the framework clock is a live holder's, and is never taken", async () => {
                writeEarlierLiveFile(livePath, "from yesterday", DAY_ONE_EVENING);
                writeFileSync(lockPath, "4242\n", "utf8");
                FileStamps.setModifiedAt(lockPath, Instant.fromIso("2026-03-02T00:00:00.000Z"));
                Clock.freeze(Instant.fromIso("2026-03-02T00:00:30.000Z"));
                steadyTime.install();
                pollingSleeps.install();

                const identityOfHeldLock = FileStamps.identityOf(lockPath);
                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));

                await writeLine(transport, "async", "first line today");
                await transport.close();

                expect(filesIn(temporaryDirectory)).toEqual(["app.log", "app.log.rotating"]);
                expect(messagesIn(livePath)).toEqual(["from yesterday", "first line today"]);
                expect(FileStamps.identityOf(lockPath)).toBe(identityOfHeldLock);
                expect(readFileSync(lockPath, "utf8")).toBe("4242\n");

                // It waited for the holder, as it waits for any live one.
                expect(pollingSleeps.requestedSleepsMs.length).toBeGreaterThan(0);
            });
        });

        describe("pruning", () => {
            test.each([
                {
                    strategyName: "daily",
                    makeStrategy: (): RotationStrategy => new DailyRotationStrategy({ maxFiles: 3 }),
                    archiveNameOf: (index: number): string => `app-2026-02-${String(index + 1).padStart(2, "0")}.log`,
                },
                {
                    strategyName: "size",
                    makeStrategy: (): RotationStrategy => new SizeRotationStrategy({ maxBytes: 1024, maxFiles: 3 }),
                    archiveNameOf: (index: number): string => `app-20260201T0000${String(index).padStart(2, "0")}000Z.log`,
                },
            ])("the $strategyName strategy's prune tolerates an archive another process removed first, and keeps the newest maxFiles", async ({ makeStrategy, archiveNameOf }) => {
                // Two processes pruning at once list the same archives, so
                // the second to remove each one finds it gone.
                const archiveNames = Array.from({ length: 12 }, (_, index) => archiveNameOf(index));

                for (const archiveName of archiveNames)
                {
                    writeFileSync(joinPath(temporaryDirectory, archiveName), "archived\n", "utf8");
                }

                writeFileSync(livePath, "live\n", "utf8");

                const context = {
                    absolutePath: livePath,
                    bytesWrittenSinceOpen: 0,
                    openTimestamp: DAY_ONE_LATE,
                    currentTimestamp: DAY_ONE_LATE,
                };
                const outcomes = await Promise.allSettled([
                    makeStrategy().afterRotation(context),
                    makeStrategy().afterRotation(context),
                ]);

                expect(outcomes.map((outcome) => outcome.status)).toEqual(["fulfilled", "fulfilled"]);
                expect(filesIn(temporaryDirectory)).toEqual([...archiveNames.slice(-3), "app.log"].sort());
            });
        });

        describe("the sync rotation path", () => {
            test("regression: a sync rotation with async writes still buffered keeps every line, in the file each was written for, without the stream failing", async () => {
                // The sync path once destroyed the stream with lines still
                // buffered in it: those lines were lost, and the writes
                // pending on the stream failed with ERR_STREAM_DESTROYED,
                // crashing the process. Ending the stream instead flushes
                // them into the file they were written for, the archive.
                writeEarlierLiveFile(livePath, "opened", DAY_ONE_LATE);
                Clock.freeze(DAY_ONE_LATE);

                const consoleErrorSpy = spyOn(console, "error");
                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));
                const bufferedMessages = Array.from({ length: 60 }, (_, index) => `buffered ${index} ${"x".repeat(60)}`);

                try
                {
                    await writeLine(transport, "async", "stream open");
                    await waitForMessagesOnDisk(livePath, ["stream open"]);

                    await Promise.all(bufferedMessages.map((message) => writeLine(transport, "async", message)));

                    Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);

                    await writeLine(transport, "sync", "fatal just after midnight");
                    await transport.close();

                    const archivePath = joinPath(temporaryDirectory, "app-2026-03-01.log");

                    await waitForMessagesOnDisk(archivePath, bufferedMessages);

                    expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-01.log", "app.log"]);
                    expect(messagesIn(archivePath)).toEqual(["opened", "stream open", ...bufferedMessages]);
                    expect(messagesIn(livePath)).toEqual(["fatal just after midnight"]);
                    expect(consoleErrorSpy).not.toHaveBeenCalled();
                }
                finally
                {
                    consoleErrorSpy.mockRestore();
                }
            });

            test("a sync rotation keeps every line written before it when the stream has not yet opened its file, which the stream then opens at the live path", async () => {
                // A stream opens its file only when the event loop next
                // turns, so async writes made without one turn in between
                // are all buffered in a stream with no file yet. A sync
                // rotation then renames the file before the stream opens
                // one, and the stream opens the new live file, which the
                // sync write has just created, and writes its lines there.
                writeEarlierLiveFile(livePath, "opened", DAY_ONE_LATE);
                Clock.freeze(DAY_ONE_LATE);

                const consoleErrorSpy = spyOn(console, "error");
                const transport = openTransport(new DailyRotationStrategy({ maxFiles: 0 }));
                const bufferedMessages = Array.from({ length: 30 }, (_, index) => `buffered ${index}`);
                const archivePath = joinPath(temporaryDirectory, "app-2026-03-01.log");

                try
                {
                    // The sync write makes the first look at the file and
                    // the log directory, so the async writes after it wait
                    // on no file-system call.
                    await writeLine(transport, "sync", "sync day one");
                    await Promise.all(bufferedMessages.map((message) => writeLine(transport, "async", message)));

                    Clock.freeze(DAY_TWO_JUST_AFTER_MIDNIGHT);

                    await writeLine(transport, "sync", "fatal just after midnight");
                    await waitForMessagesOnDisk(livePath, bufferedMessages);

                    expect(filesIn(temporaryDirectory)).toEqual(["app-2026-03-01.log", "app.log"]);
                    expect(messagesIn(archivePath)).toEqual(["opened", "sync day one"]);
                    expect(messagesIn(livePath)).toEqual(["fatal just after midnight", ...bufferedMessages]);
                    expect(consoleErrorSpy).not.toHaveBeenCalled();
                }
                finally
                {
                    consoleErrorSpy.mockRestore();
                }
            });
        });
    });

    describe("several processes sharing one log file", () => {
        // Real processes, each running the shared-log-file writer, which
        // writes through its own RotatingFileTransport to one file. These
        // are what only processes can prove: lines from concurrent
        // processes interleaving in one file, and the lock contended for
        // by processes the operating system schedules.
        SubprocessApp.installTeardown();

        let logDirectory: string;
        let goPath: string;
        let controlPath: string;

        /** One writer process, and the id it writes into every line. */
        type RunningWriter = {
            readonly writerId: string;
            readonly process: SubprocessApp;
        };

        beforeEach(() => {
            logDirectory = joinPath(temporaryDirectory, "logs");
            goPath = joinPath(temporaryDirectory, "go");
            controlPath = joinPath(temporaryDirectory, "control.json");
            mkdirSync(logDirectory);
        });

        /**
         * Starts `writerCount` writers, each given `writerArguments`, and
         * lets them all start writing at once.
         */
        async function startWriters(writerCount: number, writerArguments: readonly string[]): Promise<readonly RunningWriter[]>
        {
            const writerIds = Array.from({ length: writerCount }, (_, index) => `w${index}`);
            const startedWriters = await Promise.all(writerIds.map(async (writerId) => ({
                writerId: writerId,
                process: await SubprocessApp.start(SHARED_LOG_WRITER_ROOT, {
                    arguments: [`--log=${joinPath(logDirectory, "app.log")}`, `--writer=${writerId}`, `--go=${goPath}`, ...writerArguments],
                    readiness: { kind: "output", fragment: "ready" },
                }),
            })));

            writeFileSync(goPath, "", "utf8");

            return startedWriters;
        }

        /**
         * Waits for every writer to exit, and hands back how many lines each
         * wrote. A writer that crashed, a stream failure among the causes,
         * exits non-zero; one the transport reported a failure for writes
         * it on stderr.
         */
        async function linesWrittenBy(runningWriters: readonly RunningWriter[]): Promise<ReadonlyMap<string, number>>
        {
            const writtenLineCounts = new Map<string, number>();

            for (const runningWriter of runningWriters)
            {
                const exit = await runningWriter.process.waitForExit();
                const countMatch = /writer=\S+ wrote=(\d+)/u.exec(runningWriter.process.standardOutput);

                expect({ writer: runningWriter.writerId, exit: exit, standardError: runningWriter.process.standardError })
                    .toEqual({ writer: runningWriter.writerId, exit: { exitCode: 0, signalCode: null }, standardError: "" });
                expect(countMatch).not.toBeNull();

                writtenLineCounts.set(runningWriter.writerId, Number(countMatch?.[1]));
            }

            return writtenLineCounts;
        }

        /** Waits until every writer has said it wrote its lines of `day`. */
        async function waitForEveryWriterToReach(runningWriters: readonly RunningWriter[], day: string): Promise<void>
        {
            for (const runningWriter of runningWriters)
            {
                await runningWriter.process.waitForStandardOutput(`writer=${runningWriter.writerId} day=${day}`, 15_000);
            }
        }

        /**
         * Every line in the log directory's files, keyed by file, with no
         * lock or set-aside file among them.
         */
        function linesByFile(): ReadonlyMap<string, readonly WrittenLine[]>
        {
            const fileNames = filesIn(logDirectory);

            expect(fileNames.filter((fileName) => fileName.includes(".rotating"))).toEqual([]);

            return new Map(fileNames.map((fileName) => [fileName, writtenLinesOf(joinPath(logDirectory, fileName))]));
        }

        /**
         * Every line each writer wrote is in the files exactly once, whole,
         * and saying exactly what it was written to say: none torn by
         * another process's write, merged with another line, damaged or
         * lost to a rotation.
         */
        function expectEveryLineOnceAndWhole(
            fileLines: ReadonlyMap<string, readonly WrittenLine[]>,
            writtenLineCounts: ReadonlyMap<string, number>,
            paddingLength: number
        ): void
        {
            const everyLine = [...fileLines.values()].flat();
            const foundMessages = everyLine.map((writtenLine) => writtenLine?.message ?? "(not a whole record)").sort();
            const expectedMessages: string[] = [];

            for (const [writerId, writtenLineCount] of writtenLineCounts)
            {
                for (let lineNumber = 0; lineNumber < writtenLineCount; lineNumber++)
                {
                    expectedMessages.push(SharedLogLine.messageOf(writerId, lineNumber, paddingLength));
                }
            }

            expect(foundMessages.length).toBe(expectedMessages.length);
            expect(foundMessages).toEqual(expectedMessages.sort());
        }

        slowTest("size rotation across four processes rotates the shared file again and again, and tears, merges, duplicates and loses no line", async () => {
            const runningWriters = await startWriters(4, ["--strategy=size", "--max-bytes=16384", "--max-files=0", "--lines=300", "--sync-every=25", "--padding=100"]);
            const writtenLineCounts = await linesWrittenBy(runningWriters);
            const fileLines = linesByFile();

            expectEveryLineOnceAndWhole(fileLines, writtenLineCounts, 100);
            expect([...fileLines.keys()].filter((fileName) => fileName !== "app.log").length).toBeGreaterThanOrEqual(5);
        }, 30_000);

        slowTest("size rotation across four processes keeps exactly maxFiles archives", async () => {
            const runningWriters = await startWriters(4, ["--strategy=size", "--max-bytes=16384", "--max-files=3", "--lines=300", "--sync-every=25", "--padding=100"]);

            await linesWrittenBy(runningWriters);

            expect([...linesByFile().keys()].filter((fileName) => fileName !== "app.log")).toHaveLength(3);
        }, 30_000);

        slowTest("daily rotation across four processes writing through midnight makes one archive, holding no line of the next day", async () => {
            // The log file is there before the writers start, as a server
            // that has run before leaves it.
            writeFileSync(joinPath(logDirectory, "app.log"), "", "utf8");
            SharedLogControl.write(controlPath, { now: "2026-03-01T23:59:00.000Z", stop: false });

            const runningWriters = await startWriters(4, ["--strategy=daily", "--max-files=0", `--control=${controlPath}`, "--per-day=40", "--interval-ms=2", "--sync-every=25", "--padding=40"]);

            await waitForEveryWriterToReach(runningWriters, "2026-03-01");
            SharedLogControl.write(controlPath, { now: "2026-03-02T00:00:01.000Z", stop: false });
            await waitForEveryWriterToReach(runningWriters, "2026-03-02");
            SharedLogControl.write(controlPath, { now: "2026-03-02T00:00:01.000Z", stop: true });

            const writtenLineCounts = await linesWrittenBy(runningWriters);
            const fileLines = linesByFile();
            const archiveLines = fileLines.get("app-2026-03-01.log") ?? [];
            const liveLines = fileLines.get("app.log") ?? [];

            expect([...fileLines.keys()]).toEqual(["app-2026-03-01.log", "app.log"]);
            expect(archiveLines.filter((writtenLine) => writtenLine?.ts.startsWith("2026-03-02") === true)).toEqual([]);
            expect(liveLines.filter((writtenLine) => writtenLine?.ts.startsWith("2026-03-02") === true).length).toBeGreaterThanOrEqual(4 * 40);
            expectEveryLineOnceAndWhole(fileLines, writtenLineCounts, 40);
        }, 30_000);

        slowTest("daily rotation across four processes over several midnights keeps maxFiles archives, one per day, each holding only its day", async () => {
            // Each writer writes its lines of a day, then waits for the next,
            // so all four meet each midnight together with their first line
            // of the new day.
            writeFileSync(joinPath(logDirectory, "app.log"), "", "utf8");
            SharedLogControl.write(controlPath, { now: "2026-03-01T00:00:01.000Z", stop: false });

            const runningWriters = await startWriters(4, ["--strategy=daily", "--max-files=2", `--control=${controlPath}`, "--per-day=25", "--pause-after-day=true", "--sync-every=10", "--padding=40"]);

            for (const [day, nextDay] of [["2026-03-01", "2026-03-02"], ["2026-03-02", "2026-03-03"], ["2026-03-03", "2026-03-04"], ["2026-03-04", "2026-03-05"]] as const)
            {
                await waitForEveryWriterToReach(runningWriters, day);
                SharedLogControl.write(controlPath, { now: `${nextDay}T00:00:01.000Z`, stop: false });
            }

            await waitForEveryWriterToReach(runningWriters, "2026-03-05");
            SharedLogControl.write(controlPath, { now: "2026-03-05T00:00:01.000Z", stop: true });

            const writtenLineCounts = await linesWrittenBy(runningWriters);
            const fileLines = linesByFile();

            expect([...writtenLineCounts.values()]).toEqual([125, 125, 125, 125]);
            expect([...fileLines.keys()]).toEqual(["app-2026-03-03.log", "app-2026-03-04.log", "app.log"]);

            for (const [fileName, day] of [["app-2026-03-03.log", "2026-03-03"], ["app-2026-03-04.log", "2026-03-04"], ["app.log", "2026-03-05"]] as const)
            {
                const linesOfFile = fileLines.get(fileName) ?? [];

                expect({ fileName: fileName, lineCount: linesOfFile.length, linesOfAnotherDay: linesOfFile.filter((writtenLine) => writtenLine?.ts.startsWith(day) !== true).length })
                    .toEqual({ fileName: fileName, lineCount: 4 * 25, linesOfAnotherDay: 0 });
            }
        }, 30_000);

        slowTest("six processes writing long lines of characters UTF-8 writes as several bytes, as fast as they can and on both paths, tear, merge, duplicate and lose no line", async () => {
            const runningWriters = await startWriters(6, ["--strategy=size", "--max-bytes=131072", "--max-files=0", "--lines=600", "--sync-every=7", "--padding=600"]);
            const writtenLineCounts = await linesWrittenBy(runningWriters);

            expect([...writtenLineCounts.values()]).toEqual([600, 600, 600, 600, 600, 600]);
            expectEveryLineOnceAndWhole(linesByFile(), writtenLineCounts, 600);
        }, 30_000);
    });
});
