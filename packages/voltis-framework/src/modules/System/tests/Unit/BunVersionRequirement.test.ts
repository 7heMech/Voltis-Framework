import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";

import packageDefinition from "../../../../../package.json" with { type: "json" };

import { Application } from "#voltis/modules/System/Application";
import { BunVersionSupport } from "#voltis/modules/System/Enums/BunVersionSupport";
import { BunVersionRequirement } from "#voltis/modules/System/Runtime/BunVersionRequirement";
import { UnsupportedBunVersionError } from "#voltis/modules/System/Runtime/UnsupportedBunVersionError";
import {
    installCapturingLogger,
    recordsCapturedOnChannel,
    warningsCapturedBy,
} from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { resetFrameworkGlobals } from "#voltis/modules/Testing/Internal/System/FrameworkGlobalsReset";

/**
 * The range of Bun versions the framework supports, and what an
 * application does when it starts outside it. An application on an older
 * Bun would run without fixes the framework relies on, so this file pins
 * that such a Bun is refused, that a newer one only warns, where the
 * range's two edges fall, that the framework's own `package.json`
 * declares a range the running Bun is inside, and that an application's
 * boot applies the requirement before it loads anything.
 */

const RANGE = ">=1.4.5 <1.5.0";

let restoreLogger: (() => void) | null = null;
let emptyApplicationFolder: string | null = null;

afterEach(async () =>
{
    restoreLogger?.();
    restoreLogger = null;

    if (emptyApplicationFolder !== null)
    {
        await rm(emptyApplicationFolder, { recursive: true, force: true });
        emptyApplicationFolder = null;

        // A booted Application binds process-wide state, even when its boot fails.
        resetFrameworkGlobals();
    }
});

describe("BunVersionRequirement", () =>
{
    describe("supportOf", () =>
    {
        test("a version older than the range's first version is below the minimum", () =>
        {
            const requirement = new BunVersionRequirement(RANGE);

            expect(requirement.supportOf("1.4.4")).toBe(BunVersionSupport.BelowMinimum);
            expect(requirement.supportOf("1.3.14")).toBe(BunVersionSupport.BelowMinimum);
            expect(requirement.supportOf("0.9.0")).toBe(BunVersionSupport.BelowMinimum);
        });

        test("the range's first version and every later patch release of its line are supported", () =>
        {
            const requirement = new BunVersionRequirement(RANGE);

            expect(requirement.supportOf("1.4.5")).toBe(BunVersionSupport.Supported);
            expect(requirement.supportOf("1.4.6")).toBe(BunVersionSupport.Supported);
            expect(requirement.supportOf("1.4.99")).toBe(BunVersionSupport.Supported);
        });

        test("the range's end and every version past it are above the tested versions", () =>
        {
            const requirement = new BunVersionRequirement(RANGE);

            expect(requirement.supportOf("1.5.0")).toBe(BunVersionSupport.AboveTested);
            expect(requirement.supportOf("1.5.3")).toBe(BunVersionSupport.AboveTested);
            expect(requirement.supportOf("2.0.0")).toBe(BunVersionSupport.AboveTested);
        });

        test("versions are compared as versions, not as text, so 1.4.10 is newer than 1.4.5", () =>
        {
            const requirement = new BunVersionRequirement(RANGE);

            expect(requirement.supportOf("1.4.10")).toBe(BunVersionSupport.Supported);
            expect(requirement.supportOf("1.10.0")).toBe(BunVersionSupport.AboveTested);
        });

        test("a pre-release of the range's first version is older than it", () =>
        {
            const requirement = new BunVersionRequirement(RANGE);

            expect(requirement.supportOf("1.4.5-canary.1")).toBe(BunVersionSupport.BelowMinimum);
        });
    });

    describe("enforceOn", () =>
    {
        test("a Bun older than the range is refused with an error naming the running version and the range", () =>
        {
            const requirement = new BunVersionRequirement(RANGE);

            let refusal: unknown = null;

            try
            {
                requirement.enforceOn("1.4.4");
            }
            catch (thrown)
            {
                refusal = thrown;
            }

            expect(refusal).toBeInstanceOf(UnsupportedBunVersionError);

            const unsupportedVersionError = refusal as UnsupportedBunVersionError;

            expect(unsupportedVersionError.runningVersion).toBe("1.4.4");
            expect(unsupportedVersionError.supportedRange).toBe(RANGE);
            expect(unsupportedVersionError.message).toContain("Bun 1.4.4 is too old");
            expect(unsupportedVersionError.message).toContain(RANGE);
        });

        test("a Bun newer than the range starts the application, with one warning on the Application channel", async () =>
        {
            const capturingLogger = installCapturingLogger();
            restoreLogger = capturingLogger.restore;

            const requirement = new BunVersionRequirement(RANGE);

            expect(() => requirement.enforceOn("1.5.0")).not.toThrow();

            const warnings = await warningsCapturedBy(capturingLogger.transport);

            expect(warnings).toHaveLength(1);
            expect(warnings[0]?.message).toContain("Bun 1.5.0 is newer than the versions");
            expect(warnings[0]?.message).toContain(RANGE);
            expect(await recordsCapturedOnChannel(capturingLogger.transport, "Application")).toHaveLength(1);
        });

        test("a Bun inside the range starts the application and logs nothing", async () =>
        {
            const capturingLogger = installCapturingLogger();
            restoreLogger = capturingLogger.restore;

            const requirement = new BunVersionRequirement(RANGE);

            expect(() => requirement.enforceOn("1.4.5")).not.toThrow();
            expect(await recordsCapturedOnChannel(capturingLogger.transport, "Application")).toHaveLength(0);
        });
    });

    describe("at an application's boot", () =>
    {
        test("boot() applies the requirement to the running Bun before any config loads, and a refusal fails the boot", async () =>
        {
            // The folder holds no application, so a boot that reached its
            // config would fail on the missing files instead: the refusal
            // below can only come from a check that ran first.
            emptyApplicationFolder = await mkdtemp(joinPath(tmpdir(), "voltis-bun-version-boot-"));

            const refusal = new UnsupportedBunVersionError("1.4.4", RANGE);
            const enforceOn = spyOn(BunVersionRequirement.prototype, "enforceOn").mockImplementation(() =>
            {
                throw refusal;
            });
            const fatalBannerLines = spyOn(console, "error").mockImplementation(() => {});

            try
            {
                const application = new Application({ basePath: emptyApplicationFolder });

                let bootFailure: unknown = null;

                try
                {
                    await application.boot();
                }
                catch (thrown)
                {
                    bootFailure = thrown;
                }

                expect(bootFailure).toBe(refusal);
                expect(enforceOn).toHaveBeenCalledTimes(1);
                expect(enforceOn).toHaveBeenCalledWith(Bun.version);

                // The refusal is shown in the fatal boot report, where a developer sees it.
                const printedReport = fatalBannerLines.mock.calls.map((printedLine) => String(printedLine[0])).join("\n");

                expect(printedReport).toContain("Bun 1.4.4 is too old");
                expect(printedReport).toContain(RANGE);
            }
            finally
            {
                enforceOn.mockRestore();
                fatalBannerLines.mockRestore();
            }
        });
    });

    describe("the range's written form", () =>
    {
        test.each([
            ">=1.4.5",
            "^1.4.5",
            ">=1.4.5 <1.5",
            ">= 1.4.5 < 1.5.0",
            "1.4.5",
            "",
        ])("a range written as %p is refused when the requirement is built", (malformedRange) =>
        {
            expect(() => new BunVersionRequirement(malformedRange)).toThrow("is not written as");
        });
    });

    describe("ofFramework", () =>
    {
        test("reads the range the framework's package.json declares in engines.bun", () =>
        {
            expect(BunVersionRequirement.ofFramework().supportedRange).toBe(packageDefinition.engines.bun);
        });

        test("the Bun running this suite is inside the framework's range", () =>
        {
            expect(BunVersionRequirement.ofFramework().supportOf(Bun.version)).toBe(BunVersionSupport.Supported);
        });
    });
});
