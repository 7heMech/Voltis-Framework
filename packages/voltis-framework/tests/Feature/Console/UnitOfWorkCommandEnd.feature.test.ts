import { describe, expect, test } from "bun:test";
import { Application } from "#voltis/modules/System/main";
import { ProcessStreamCapture } from "#voltis/modules/Testing/Internal/Console/ProcessStreamCapture";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry } from "../Support/LogFileReader";
import { UnitOfWorkAppFixture } from "../Support/UnitOfWorkAppFixture";

/**
 * The unit of work's report at a command's end, through a booted app
 * and the real console kernel, called in-process through `callCommand()`
 * and run in-process through `runFromCommandLine()`, the entry a
 * project's `main.ts` hands argv to.
 *
 * A command that stages a journal entry and never commits it warns at
 * its end, whatever exit code it returns: an exit code is the command's
 * answer, not a failure of its scope. One that throws stays silent, its
 * staged write abandoned with it. A command declaring
 * `runsInRequestScope = false` has no scope at all, so its staging is
 * refused, and its throw becomes its exit code. The kernel builds a
 * userland command through the invocation's store, and a framework
 * command through the framework's own entry.
 *
 * Each command names itself by a key, and the fixture's witness logs
 * one record carrying it when the command's scope ends, after whatever
 * the unit of work reported then: each case reads the log through that
 * record, so it never judges a scope whose end is not yet logged.
 */

/** Every record up to and including the witness record of the scope that `key` names. */
function entriesThroughScopeEnd(applicationRoot: string, key: string): Promise<readonly LoggedEntry[]>
{
    return LogFileReader.entriesThrough(
        UnitOfWorkAppFixture.logFilePath(applicationRoot),
        `the witness record of '${key}'`,
        (entry) => entry.channel === "Witness" && entry.message === "The scope ended." && entry.context["key"] === key
    );
}

/** The unit of work's warnings that staged writes were never committed. */
function stagedWriteWarnings(entries: readonly LoggedEntry[]): readonly LoggedEntry[]
{
    return entries.filter((entry) => entry.channel === "Database"
        && entry.level === "warn"
        && entry.message.includes("never committed"));
}

/** The outcome the witness of `key`'s scope logged, from the records read through it. */
function scopeOutcomeOf(entries: readonly LoggedEntry[], key: string): { readonly outcome: unknown; readonly reason: unknown }
{
    const witnessRecord = entries.at(-1);

    if (witnessRecord === undefined || witnessRecord.context["key"] !== key)
    {
        throw new Error(`expected the records to end with the witness record of '${key}'`);
    }

    return { outcome: witnessRecord.context["outcome"], reason: witnessRecord.context["reason"] };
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

describe("the unit of work's report at a command's end, through the console kernel (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a command called in-process that stages without committing warns at its end, naming the table and the count", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const result = await featureApp.app.callCommand("journal:stage", ["called"]);
        const entries = await entriesThroughScopeEnd(applicationRoot, "called");
        const warnings = stagedWriteWarnings(entries);

        expect(result).toEqual({ exitCode: 0 });
        expect(scopeOutcomeOf(entries, "called")).toEqual({ outcome: "completed", reason: null });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.context).toEqual({ stagedWriteCount: 1, stagedWritesByTable: { journal_entries: 1 } });
    });

    test("a command run from the command line in-process that stages without committing warns at its end", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();

        const exitCode = await unbootedApplication(applicationRoot).runFromCommandLine(["journal:stage", "from-argv"]);
        const entries = await entriesThroughScopeEnd(applicationRoot, "from-argv");

        expect(exitCode).toBe(0);
        expect(scopeOutcomeOf(entries, "from-argv")).toEqual({ outcome: "completed", reason: null });
        expect(stagedWriteWarnings(entries)).toHaveLength(1);
    });

    test("a command that throws after staging stays silent: its staged write was abandoned with it", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const captured = await ProcessStreamCapture.during(() => featureApp.app.callCommand("journal:stage", ["threw", "--throw"]));
        const entries = await entriesThroughScopeEnd(applicationRoot, "threw");

        expect(captured.result).toEqual({ exitCode: 1 });
        expect(captured.stderr).toContain("The journal command failed after staging its entry.");
        expect(scopeOutcomeOf(entries, "threw")).toEqual({ outcome: "failed", reason: "threw" });
        expect(stagedWriteWarnings(entries)).toEqual([]);
    });

    test("a command that returns a non-zero exit code still warns: the exit code is its answer, and its scope completed", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const result = await featureApp.app.callCommand("journal:stage", ["exited", "--exit-code=3"]);
        const entries = await entriesThroughScopeEnd(applicationRoot, "exited");

        expect(result).toEqual({ exitCode: 3 });
        expect(scopeOutcomeOf(entries, "exited")).toEqual({ outcome: "completed", reason: null });
        expect(stagedWriteWarnings(entries)).toHaveLength(1);
    });

    test("a command declaring runsInRequestScope = false, run from the command line, has its staging refused with no-scope, rendered once and answered as exit code 1", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const refusal = "stage() needs the unit of work, which lives in a request scope, and no scope is active";

        const captured = await ProcessStreamCapture.during(
            () => unbootedApplication(applicationRoot).runFromCommandLine(["journal:stage-unscoped"])
        );
        // runFromCommandLine() shuts the app down before it returns, so
        // the log file is complete once it has.
        const errorEntries = (await LogFileReader.entries(UnitOfWorkAppFixture.logFilePath(applicationRoot)))
            .filter((entry) => entry.level === "error" && entry.message.includes(refusal));

        expect(captured.result).toBe(1);
        expect(captured.stderr).toContain(`UnitOfWorkUnavailableError: ${refusal}`);
        expect(captured.stderr.split(refusal)).toHaveLength(2);
        expect(errorEntries).toHaveLength(1);
    });

    test("a framework command in the same app runs through the framework's own entry: schema:validate checks the module's table declaration", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.boot(applicationRoot);

        const captured = await ProcessStreamCapture.during(() => featureApp.app.handleCommand(["schema:validate"]));

        expect(captured.result).toBe(0);
        expect(captured.stdout).toContain("Schema valid: 1 table(s), 0 enum type(s) across 1 file(s) (Journal).");
    });
});
