import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";

import { FRAMEWORK_CHANNELS, isFrameworkChannel } from "@voltis/modules/Logging/FrameworkChannels";

/**
 * This test file pins the invariant that **every log record framework code
 * produces lands on a reserved framework channel**.
 *
 * Two distinct ways to break it, one test each:
 *
 * 1. Emitting on a channel that {@link FRAMEWORK_CHANNELS} does not reserve.
 *    `Logger.channel()` accepts any string and simply memoises it, so an
 *    unreserved name escapes both protections the reserved set provides:
 *    `LoggerConfigurator` never rejects a userland channel of the same name
 *    (userland silently reconfigures framework output), and the
 *    `logging.framework.level` group threshold never applies to it.
 *
 * 2. Logging with no channel at all. `log().info(...)` dispatches from
 *    `defaultChannelName` — that is `logging.default`, the USERLAND channel.
 *    Framework records then wear the app's own channel label, ignore
 *    `framework.level` entirely, and inherit whatever level override the app
 *    set for its own logging. `log().info(...)` remains correct in userland;
 *    it is only framework source that must always name a channel.
 *
 * The invariant is **one-directional**: every emitted channel must be
 * reserved, but a reserved channel need not be emitted. Names are
 * deliberately reserved ahead of the code that will use them (`Router` and
 * `Container` are documented but not yet emitted on), and userland is
 * explicitly allowed to *write* to a reserved channel — it just cannot
 * reconfigure one. Do not "tighten" this into a two-way equality check.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// A channel name passed as a string literal, e.g. `log().channel("HTTP")` or
// `this.logger.channel("Application")`. Every framework call site passes a
// literal; a dynamic `channel(someVariable)` would be invisible to this guard,
// which is itself a reason to keep passing literals.
const CHANNEL_EMISSION_PATTERN = /\.channel\(\s*(["'])([^"']+)\1\s*\)/g;

// A level call made straight on a logger rather than on a channel handle —
// `log().info(...)` or `this.logger.info(...)`. The channelled forms do not
// match: `.channel(...)` sits between the receiver and the level method.
const UNCHANNELLED_LOG_PATTERN = /(?:\blog\(\)|\.logger)\s*\.\s*(debug|info|notice|warn|error|fatal)\s*\(/g;

const LOG_LEVEL_METHODS = ["debug", "info", "notice", "warn", "error", "fatal"] as const;

interface ChannelEmission
{
    readonly channelName: string;
    readonly location: string;
}

interface UnchannelledLogCall
{
    readonly levelMethod: string;
    readonly location: string;
}

interface FrameworkLogScan
{
    readonly emissions: readonly ChannelEmission[];
    readonly unchannelledCalls: readonly UnchannelledLogCall[];
    readonly scannedFileCount: number;
}

function collectTypeScriptFiles(directory: string): string[]
{
    const entries = readdirSync(directory);
    const files: string[] = [];

    for (const entry of entries)
    {
        const fullPath = join(directory, entry);
        const stats = statSync(fullPath);

        if (stats.isDirectory())
        {
            // Skip test trees — they emit on userland-shaped channel names
            // ("Billing", "Worker", "Orders") and exercise the userland
            // `log().info(...)` surface on purpose.
            if (entry === "tests")
            {
                continue;
            }

            files.push(...collectTypeScriptFiles(fullPath));
            continue;
        }

        if (stats.isFile() && entry.endsWith(".ts"))
        {
            files.push(fullPath);
        }
    }

    return files;
}

/**
 * Docblocks illustrate both APIs with example code — `log().channel('Foo')` in
 * `Helpers/log.ts`, `log().info('Processing job...')` in `Logger.ts`, the
 * latter documenting the legitimate userland surface. Those are prose, not
 * emissions, so comment lines are skipped rather than stripping comments
 * wholesale: naive stripping would truncate any code line containing a `//`
 * inside a string literal and silently hide a real call.
 */
function isCommentLine(line: string): boolean
{
    const trimmedLine = line.trim();

    return trimmedLine.startsWith("//")
        || trimmedLine.startsWith("*")
        || trimmedLine.startsWith("/*");
}

function findChannelNamesInLine(line: string): string[]
{
    // Group 2 is the channel name. It is not an optional group, so a match
    // always carries it — the assertion narrows away the
    // `noUncheckedIndexedAccess` undefined rather than assuming a shape.
    return [...line.matchAll(CHANNEL_EMISSION_PATTERN)].map((match) => match[2] as string);
}

function findUnchannelledLevelMethodsInLine(line: string): string[]
{
    return [...line.matchAll(UNCHANNELLED_LOG_PATTERN)].map((match) => match[1] as string);
}

/**
 * The line, counted from 1, of the first line in `moduleRelativePath`
 * holding `searchedText`, or 0 when no line holds it. Read from the file
 * as it is, so a check against a line number never needs updating when
 * the file is edited.
 */
function lineNumberOf(moduleRelativePath: string, searchedText: string): number
{
    const sourceLines = readFileSync(join(MODULES_ROOT, moduleRelativePath), "utf-8").split("\n");

    return sourceLines.findIndex((line) => line.includes(searchedText)) + 1;
}

function scanFrameworkSource(): FrameworkLogScan
{
    const emissions: ChannelEmission[] = [];
    const unchannelledCalls: UnchannelledLogCall[] = [];
    const filePaths = collectTypeScriptFiles(MODULES_ROOT);

    for (const filePath of filePaths)
    {
        const readableFilePath = relative(MODULES_ROOT, filePath).split(sep).join("/");

        readFileSync(filePath, "utf-8").split("\n").forEach((line, lineIndex) =>
        {
            if (isCommentLine(line))
            {
                return;
            }

            const location = `${readableFilePath}:${lineIndex + 1}`;

            for (const channelName of findChannelNamesInLine(line))
            {
                emissions.push({ channelName: channelName, location: location });
            }

            for (const levelMethod of findUnchannelledLevelMethodsInLine(line))
            {
                unchannelledCalls.push({ levelMethod: levelMethod, location: location });
            }
        });
    }

    return { emissions: emissions, unchannelledCalls: unchannelledCalls, scannedFileCount: filePaths.length };
}

describe("Framework log output — every record lands on a reserved channel", () =>
{
    test("the scanners recognise the exact shapes they must catch and ignore", () =>
    {
        // Both scans below can only report what their patterns match, and the
        // unchannelled scan is expected to find NOTHING in a healthy tree — so
        // a pattern that quietly stopped matching would let it pass over an
        // empty result forever. Pin both patterns against known samples.
        expect(findChannelNamesInLine(`log().channel("HTTP").info("ok");`)).toEqual(["HTTP"]);
        expect(findChannelNamesInLine(`this.logger.channel('Application').warn("x");`)).toEqual(["Application"]);

        expect(findUnchannelledLevelMethodsInLine(`log().info("boot complete");`)).toEqual(["info"]);
        expect(findUnchannelledLevelMethodsInLine(`this.logger.warn("careful");`)).toEqual(["warn"]);

        // The channelled forms are the correct shape and must never be flagged.
        expect(findUnchannelledLevelMethodsInLine(`log().channel("HTTP").info("ok");`)).toEqual([]);
        expect(findUnchannelledLevelMethodsInLine(`this.logger.channel("Application").warn("x");`)).toEqual([]);

        // Every level method the Logger exposes is covered, not just the
        // handful that happen to be in use today.
        for (const levelMethod of LOG_LEVEL_METHODS)
        {
            expect(findUnchannelledLevelMethodsInLine(`log().${levelMethod}("m");`)).toEqual([levelMethod]);
        }
    });

    test("the source scan reaches the real module tree and its known emitters", () =>
    {
        // Without this, a broken root path would produce zero findings and
        // both tests below would pass vacuously over nothing.
        const scan = scanFrameworkSource();
        const emittedChannels = new Set(scan.emissions.map((emission) => emission.channelName));

        // The kernel's own channel call, at the line it is on now: the
        // scan must report it there, path and line, or its locations are
        // wrong. Found by its text, so the check holds as the file changes;
        // a line of 0 means the call itself was renamed or moved away.
        const kernelLogLine = lineNumberOf("System/SystemKernel.ts", 'log().channel("Kernel")');

        expect(scan.scannedFileCount).toBeGreaterThan(100);
        expect(kernelLogLine).toBeGreaterThan(0);
        expect(scan.emissions.some((emission) => emission.location === `System/SystemKernel.ts:${kernelLogLine}`)).toBe(true);

        for (const expectedChannel of ["Kernel", "HTTP", "Application", "Console", "Server", "Encryption", "Hashing", "Database", "Queue", "Events", "Session", "View", "Mail", "Auth"])
        {
            expect(emittedChannels.has(expectedChannel)).toBe(true);
        }
    });

    test("every channel framework code emits on is declared in FRAMEWORK_CHANNELS", () =>
    {
        const unreservedEmissions = scanFrameworkSource().emissions
            .filter((emission) => isFrameworkChannel(emission.channelName) === false)
            .map((emission) => `${emission.channelName} (${emission.location})`);

        // If this test ever fails, the fix is one of two things:
        //   1. Add the channel to FRAMEWORK_CHANNELS — and to the reserved
        //      channel table in docs/logging/index.md, which is the
        //      user-facing contract for what userland may not declare.
        //   2. Rename the call site onto an existing reserved channel, if the
        //      emission belongs to a channel that already exists.
        // Excluding a real framework emission here is NOT a valid fix — an
        // unreserved framework channel is the bug this guard exists to catch.
        expect(unreservedEmissions).toEqual([]);
    });

    test("no framework code logs without naming a channel — bare calls land on the userland default", () =>
    {
        const unchannelledCalls = scanFrameworkSource().unchannelledCalls
            .map((call) => `${call.levelMethod} (${call.location})`);

        // If this test ever fails, the fix is to name the channel:
        // `log().channel("Encryption").warn(...)` rather than `log().warn(...)`.
        // If the emitting module has no reserved channel yet, reserving one is
        // part of the same change.
        expect(unchannelledCalls).toEqual([]);
    });
});
