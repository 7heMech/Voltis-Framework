import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join, relative, sep } from "node:path";

import { FRAMEWORK_CHANNELS, isFrameworkChannel } from "@voltis/modules/Logging/FrameworkChannels";

/**
 * This test file pins the **coverage invariant** between the channels
 * framework code emits on and the channels {@link FRAMEWORK_CHANNELS}
 * reserves.
 *
 * `Logger.channel()` accepts any string and simply memoises it — there is
 * no validation seam at the call site. So a framework channel that is not
 * reserved escapes both protections the reserved set exists to provide:
 * `LoggerConfigurator` never rejects a userland channel of the same name
 * (so userland silently reconfigures framework output), and the
 * `logging.framework.level` group threshold never applies to it.
 *
 * The scan below walks the real `src/modules` tree so that drift fails
 * loudly here instead of shipping silently.
 *
 * The invariant is **one-directional**: every emitted channel must be
 * reserved, but a reserved channel need not be emitted. Names are
 * deliberately reserved ahead of the code that will use them (`Router`
 * and `Container` are documented but not yet emitted on), and userland is
 * explicitly allowed to *write* to a reserved channel — it just cannot
 * reconfigure one. Do not "tighten" this into a two-way equality check.
 */

const MODULES_ROOT = fileURLToPath(new URL("../../../", import.meta.url));

// Matches a channel name passed as a string literal, e.g. `log().channel("HTTP")`
// or `this.logger.channel("Application")`. Every framework call site passes a
// literal; a dynamic `channel(someVariable)` would be invisible to this guard,
// which is itself a reason to keep passing literals.
const CHANNEL_EMISSION_PATTERN = /\.channel\(\s*(["'])([^"']+)\1\s*\)/g;

interface ChannelEmission
{
    readonly channelName: string;
    readonly relativePath: string;
    readonly lineNumber: number;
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
            // ("Billing", "Worker", "Orders") on purpose, to exercise the
            // very userland path this guard protects.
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
 * Docblocks illustrate the API with example channel names
 * (`log().channel('Foo')` in `Helpers/log.ts`). Those are prose, not
 * emissions, so comment lines are skipped rather than stripping comments
 * wholesale — naive stripping would truncate any code line containing a
 * `//` inside a string literal and silently hide a real emission.
 */
function isCommentLine(line: string): boolean
{
    const trimmedLine = line.trim();

    return trimmedLine.startsWith("//")
        || trimmedLine.startsWith("*")
        || trimmedLine.startsWith("/*");
}

function collectChannelEmissions(): ChannelEmission[]
{
    const emissions: ChannelEmission[] = [];

    for (const filePath of collectTypeScriptFiles(MODULES_ROOT))
    {
        const lines = readFileSync(filePath, "utf-8").split("\n");

        lines.forEach((line, lineIndex) =>
        {
            if (isCommentLine(line))
            {
                return;
            }

            for (const match of line.matchAll(CHANNEL_EMISSION_PATTERN))
            {
                // Group 2 is the channel name. It is not an optional group, so a
                // match always carries it — the assertion narrows away the
                // `noUncheckedIndexedAccess` undefined rather than assuming a shape.
                emissions.push({
                    channelName: match[2] as string,
                    relativePath: relative(MODULES_ROOT, filePath),
                    lineNumber: lineIndex + 1,
                });
            }
        });
    }

    return emissions;
}

describe("Framework channel coverage — emitted channels are reserved channels", () =>
{
    test("the source scan actually finds the known framework emitters", () =>
    {
        // Without this, a broken root path or a regex that stops matching
        // would produce zero emissions — and the coverage test below would
        // pass vacuously over nothing. Pin the scanner itself first.
        const emissions = collectChannelEmissions();
        const emittedChannels = new Set(emissions.map((emission) => emission.channelName));

        expect(emittedChannels.has("Kernel")).toBe(true);
        expect(emittedChannels.has("HTTP")).toBe(true);
        expect(emittedChannels.has("Application")).toBe(true);
        expect(emittedChannels.has("Console")).toBe(true);
        expect(emittedChannels.has("Server")).toBe(true);

        expect(
            emissions.some((emission) => emission.relativePath === join("System", "SystemKernel.ts"))
        ).toBe(true);
    });

    test("every channel framework code emits on is declared in FRAMEWORK_CHANNELS", () =>
    {
        const unreservedEmissions = collectChannelEmissions()
            .filter((emission) => isFrameworkChannel(emission.channelName) === false)
            .map((emission) => `${emission.channelName} (${emission.relativePath.split(sep).join("/")}:${emission.lineNumber})`);

        // If this test ever fails, the fix is one of two things:
        //   1. Add the channel to FRAMEWORK_CHANNELS — and to the reserved
        //      channel table in docs/logging/index.md, which is the
        //      user-facing contract for what userland may not declare.
        //   2. Rename the call site onto an existing reserved channel, if
        //      the emission belongs to a channel that already exists.
        // Adding an exclusion list here is NOT a valid fix — an unreserved
        // framework channel is exactly the bug this guard exists to catch.
        expect(unreservedEmissions).toEqual([]);
    });
});
