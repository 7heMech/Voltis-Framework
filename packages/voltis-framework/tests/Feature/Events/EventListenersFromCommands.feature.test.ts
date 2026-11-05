import { describe, expect, test } from "bun:test";
import { Application } from "@voltis/modules/System/main";
import { ProcessStreamCapture } from "@voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import { EventsAppFixture } from "../Support/EventsAppFixture";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry } from "../Support/LogFileReader";

/**
 * Events through a booted app and the real console kernel, called
 * in-process through `callCommand()` and run through
 * `runFromCommandLine()`, the entry a project's `main.ts` hands argv to.
 *
 * A command has a scope of its own, so its listeners share its
 * request-scoped trail as a request's do, and a listener's failure becomes
 * its exit code. A command declaring `runsInRequestScope = false` has no
 * scope at all, and its dispatch and the events declared on its commit are
 * delivered at once, outside any.
 */

/** The record a run of `signals:raise` leaves, holding its trail, once it has been logged. */
async function trailLoggedFor(applicationRoot: string, signalName: string): Promise<LoggedEntry>
{
    const entries = await LogFileReader.entriesThrough(
        EventsAppFixture.logFilePath(applicationRoot),
        `the trail record of '${signalName}'`,
        (entry) => entry.channel === "Witness"
            && entry.message === "The command read its trail."
            && entry.context["signal"] === signalName
    );

    return entries.at(-1)!;
}

/**
 * An application over a composed root, constructed unbooted for
 * `runFromCommandLine()` and adopted for teardown.
 */
function unbootedApplication(applicationRoot: string): Application
{
    const application = new Application({ basePath: applicationRoot });

    FeatureApp.adopt(application, applicationRoot);

    return application;
}

describe("a module's listeners, reached by a command through the console kernel (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a command called in-process runs every listener in its own scope, its request-scoped trail shared with them", async () => {
        const applicationRoot = await EventsAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const result = await featureApp.app.callCommand("signals:raise", ["called"]);
        const record = await trailLoggedFor(applicationRoot, "called");

        expect(result).toEqual({ exitCode: 0 });
        expect(record.context["trail"]).toEqual([
            "audit: called",
            "note: called",
            "echo: called",
            "auditor: called",
            "base: called",
        ]);
    });

    test("a command run from the command line reaches the listeners the same boot wired", async () => {
        const applicationRoot = await EventsAppFixture.compose();

        const exitCode = await unbootedApplication(applicationRoot).runFromCommandLine(["signals:raise", "from-argv"]);
        const record = await trailLoggedFor(applicationRoot, "from-argv");

        expect(exitCode).toBe(0);
        expect(record.context["trail"]).toEqual([
            "audit: from-argv",
            "note: from-argv",
            "echo: from-argv",
            "auditor: from-argv",
            "base: from-argv",
        ]);
    });

    test("a listener's failure stops the listeners after it, and becomes the command's exit code and its error output", async () => {
        const applicationRoot = await EventsAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const captured = await ProcessStreamCapture.during(() => featureApp.app.callCommand("signals:raise", ["explosive"]));
        const entries = await LogFileReader.entries(EventsAppFixture.logFilePath(applicationRoot));

        expect(captured.result).toEqual({ exitCode: 1 });
        expect(captured.stderr).toContain("The note listener failed.");
        expect(entries.filter((entry) => entry.channel === "Witness")).toEqual([]);
    });

    test("a command outside any scope delivers its dispatch, and the events declared on its commit, at once and outside any scope", async () => {
        const applicationRoot = await EventsAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const result = await featureApp.app.callCommand("signals:announce-unscoped", []);
        const entries = await LogFileReader.entriesThrough(
            EventsAppFixture.logFilePath(applicationRoot),
            "the record of the declared notice",
            (entry) => entry.channel === "Witness" && entry.context["notice"] === "declared"
        );

        expect(result).toEqual({ exitCode: 0 });
        expect(entries.filter((entry) => entry.channel === "Witness").map((entry) => entry.context)).toEqual([
            { notice: "dispatched", insideScope: false },
            { notice: "declared", insideScope: false },
        ]);
    });
});
