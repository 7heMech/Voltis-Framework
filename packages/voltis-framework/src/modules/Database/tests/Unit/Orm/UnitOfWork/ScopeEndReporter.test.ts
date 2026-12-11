import { afterEach, describe, expect, test } from "bun:test";

import { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { TableRepository } from "#voltis/modules/Database/Orm/Repositories/TableRepository";
import { PersistenceRegistry } from "#voltis/modules/Database/Orm/UnitOfWork/PersistenceRegistry";
import { ScopeEndReporter } from "#voltis/modules/Database/Orm/UnitOfWork/ScopeEndReporter";
import { UnitOfWorkSettings } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkSettings";
import { UnitOfWorkState } from "#voltis/modules/Database/Orm/UnitOfWork/UnitOfWorkState";
import { jsonb } from "#voltis/modules/Database/Schema/Helpers/jsonb";
import { serial } from "#voltis/modules/Database/Schema/Helpers/serial";
import { table } from "#voltis/modules/Database/Schema/Helpers/table";
import { text } from "#voltis/modules/Database/Schema/Helpers/text";
import { LogLevel } from "#voltis/modules/Logging/LogLevel";
import { RedactionSentinels } from "#voltis/modules/Testing/Internal/Assertions/RedactionSentinels";
import { flushTestLogger, installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import { inTestRequestScope } from "#voltis/modules/Testing/Internal/RequestScope/RequestScopeTestHelpers";
import type { ScopeFailureReason } from "#voltis/modules/Container/Types/ScopeOutcome";
import type { PersistenceBinding } from "#voltis/modules/Database/Orm/Types/PersistenceBinding";
import type { DatabaseRow } from "#voltis/modules/Database/Types/DatabaseRow";
import type { CapturingTransport } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";

/**
 * What a request scope's unit of work reports when the scope ends
 * having completed: staged writes never committed, and after-commit
 * callbacks no commit took, in every environment, since a forgotten
 * commit is lost work; and tracked objects changed but never staged,
 * outside production unless the application asks for it there too. A
 * scope that failed reports nothing, and no warning carries a value.
 */

const notes = table("notes", { id: serial().primaryKey(), body: text() });
const labels = table("labels", { id: serial().primaryKey(), name: text() });
const codes = table("codes", { code: text().primaryKey(), meaning: text() });
const reminders = table("reminders", { id: serial().primaryKey(), schedule: jsonb<{ at: Date }>() });

class NoteRepository extends TableRepository<typeof notes>
{
    protected readonly table = notes;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class LabelRepository extends TableRepository<typeof labels>
{
    protected readonly table = labels;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class CodeRepository extends TableRepository<typeof codes>
{
    protected readonly table = codes;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

class ReminderRepository extends TableRepository<typeof reminders>
{
    protected readonly table = reminders;

    public trackingBinding(): PersistenceBinding
    {
        return this.binding;
    }
}

const noteRows = new NoteRepository().trackingBinding();
const labelRows = new LabelRepository().trackingBinding();
const codeRows = new CodeRepository().trackingBinding();
const reminderRows = new ReminderRepository().trackingBinding();

// Listed through a record, so a new way for a scope to fail does not
// compile here until it is added.
const FAILURE_REASON_LIST: Record<ScopeFailureReason, ScopeFailureReason> = {
    "threw": "threw",
    "producer-failed": "producer-failed",
    "disconnected": "disconnected",
    "timed-out": "timed-out",
    "shutdown": "shutdown",
    "session-ended": "session-ended",
};
const FAILURE_REASONS: readonly ScopeFailureReason[] = Object.values(FAILURE_REASON_LIST);

/** One warning the report wrote, as the suites read it. */
type ReportedWarning = {
    readonly message: string;
    readonly context: Readonly<Record<string, unknown>>;
};

const loggerRestorers: (() => void)[] = [];

afterEach(() =>
{
    for (const restoreLogger of loggerRestorers.splice(0))
    {
        restoreLogger();
    }
});

/** Captures what the report logs for the rest of the case. */
function captureLogs(): CapturingTransport
{
    const { transport, restore } = installCapturingLogger();

    loggerRestorers.push(restore);

    return transport;
}

/** A state and its reporter, under the environment and setting given. */
function scopeUnder(options: { readonly isProductionEnvironment?: boolean; readonly warnUnstagedChangesInProduction?: boolean } = {}): { readonly state: UnitOfWorkState; readonly reporter: ScopeEndReporter }
{
    const settings = UnitOfWorkSettings.fromConfig(
        options.warnUnstagedChangesInProduction === undefined ? undefined : { warnUnstagedChangesInProduction: options.warnUnstagedChangesInProduction },
        undefined,
        options.isProductionEnvironment ?? false
    );
    const reporter = new ScopeEndReporter(settings);

    const store = new RequestScopedInstanceStore();

    // A store of its own, in the request the test runs as.
    return { state: UnitOfWorkState.forStore(store, RequestScope.requireFrame().requestScopedInstanceStore, new PersistenceRegistry(), reporter, settings), reporter: reporter };
}

/** Tracks `storedRow` in `state` as a read through `binding` would, handing out a copy. */
function load<RowType extends DatabaseRow>(state: UnitOfWorkState, binding: PersistenceBinding, storedRow: RowType): RowType
{
    const key = binding.readKey(storedRow);

    if (key === null)
    {
        throw new Error("A stored row in this suite always holds its key.");
    }

    // The object a read hands out is the copy materialised here.
    return state.trackLoaded(binding, key, storedRow, () => ({ ...storedRow })) as RowType;
}

/** The warnings written on the Database channel, after the logger has drained. */
async function warningsWritten(transport: CapturingTransport): Promise<readonly ReportedWarning[]>
{
    await flushTestLogger();

    return transport.records()
        .filter((record) => record.channel === "Database" && record.level === LogLevel.WARN)
        .map((record) => ({ message: record.message, context: record.context }));
}

/** The contexts of the warnings about staged writes never committed. */
async function stagedWriteReports(transport: CapturingTransport): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await warningsWritten(transport)).map((warning) => warning.context).filter((context) => "stagedWriteCount" in context);
}

/** The contexts of the warnings about tracked objects changed but never staged. */
async function unstagedChangeReports(transport: CapturingTransport): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await warningsWritten(transport)).map((warning) => warning.context).filter((context) => "changedObjectCount" in context);
}

/** The contexts of the warnings about after-commit callbacks no commit took. */
async function waitingCallbackReports(transport: CapturingTransport): Promise<readonly Readonly<Record<string, unknown>>[]>
{
    return (await warningsWritten(transport)).map((warning) => warning.context).filter((context) => "waitingCallbackCount" in context);
}

/** Queues a callback for the scope's next commit, outside any transaction, recording when it runs. */
function queueCallback(state: UnitOfWorkState, ranCallbacks: string[], label: string): void
{
    state.queueAfterCommit(() =>
    {
        ranCallbacks.push(label);
    }, null);
}

describe("ScopeEndReporter: staged writes never committed", () => {
    test("one staged write is reported when the scope completes, by table, in the singular, pointing at commit(), and at discard() then clear() to drop it", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();

        state.stage(state.own({ body: "unsaved" }, null), noteRows);
        reporter.report(state, { outcome: "completed" });

        // discard() keeps an edited object's changes in memory, so the
        // advice names clear() too: without it, dropping a loaded row's
        // staged change leaves the row reported as changed but never
        // staged.
        expect(await warningsWritten(transport)).toEqual([{
            message: "The unit of work ended with 1 staged write that was never committed, so nothing staged was written. " +
                "Call commit() to write staged changes; to drop them on purpose, call discard() and then clear().",
            context: { stagedWriteCount: 1, stagedWritesByTable: { notes: 1 } },
        }]);
    }));

    test("following the advice, discard() and then clear(), leaves nothing to report, while discard() alone leaves an edited row reported as changed", inTestRequestScope(async () => {
        const discardOnly = captureLogs();
        const onlyDiscarded = scopeUnder();
        const noteKeptByDiscard = load(onlyDiscarded.state, noteRows, { id: 1, body: "first" });

        noteKeptByDiscard.body = "edited";
        onlyDiscarded.state.stage(noteKeptByDiscard, noteRows);
        onlyDiscarded.state.discard();
        onlyDiscarded.reporter.report(onlyDiscarded.state, { outcome: "completed" });

        expect(await unstagedChangeReports(discardOnly)).toEqual([{ changedObjectCount: 1, changedObjectsByTable: { notes: 1 } }]);

        const discardThenClear = captureLogs();
        const cleared = scopeUnder();
        const noteDroppedByClear = load(cleared.state, noteRows, { id: 1, body: "first" });

        noteDroppedByClear.body = "edited";
        cleared.state.stage(noteDroppedByClear, noteRows);
        cleared.state.discard();
        cleared.state.clear();
        cleared.reporter.report(cleared.state, { outcome: "completed" });

        expect(await warningsWritten(discardThenClear)).toEqual([]);
    }));

    test("every staged write counts, a removal as much as a save, by the table each is written to, in the plural", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        state.stage(state.own({ body: "unsaved" }, null), noteRows);
        state.remove(loadedNote, noteRows);
        state.stage(state.own({ name: "urgent" }, null), labelRows);
        reporter.report(state, { outcome: "completed" });

        const [stagedWarning] = await warningsWritten(transport);

        expect(stagedWarning?.message).toStartWith("The unit of work ended with 3 staged writes that were never committed");
        expect(stagedWarning?.context).toEqual({ stagedWriteCount: 3, stagedWritesByTable: { notes: 2, labels: 1 } });
    }));

    test.each([
        [false, false],
        [false, true],
        [true, false],
        [true, true],
    ] as const)("is reported whatever the environment and setting (production: %p, unstaged changes in production: %p)", inTestRequestScope(async (isProductionEnvironment, warnUnstagedChangesInProduction) => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder({ isProductionEnvironment, warnUnstagedChangesInProduction });

        state.stage(state.own({ body: "unsaved" }, null), noteRows);
        reporter.report(state, { outcome: "completed" });

        expect(await stagedWriteReports(transport)).toEqual([{ stagedWriteCount: 1, stagedWritesByTable: { notes: 1 } }]);
    }));

    test("a scope with nothing staged and nothing changed writes nothing at all", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();

        load(state, noteRows, { id: 1, body: "first" });
        reporter.report(state, { outcome: "completed" });

        expect(await warningsWritten(transport)).toEqual([]);
    }));
});

describe("ScopeEndReporter: tracked objects changed but never staged", () => {
    test("one changed object is reported outside production, by table, in the singular", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        loadedNote.body = "edited";
        reporter.report(state, { outcome: "completed" });

        expect(await warningsWritten(transport)).toEqual([{
            message: "The unit of work ended with 1 tracked object changed but never staged, so the changes were not written. " +
                "Stage each object whose changes should be written before committing.",
            context: { changedObjectCount: 1, changedObjectsByTable: { notes: 1 } },
        }]);
    }));

    test("changed objects are counted by table, in the plural, and unchanged ones are not counted", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const firstNote = load(state, noteRows, { id: 1, body: "first" });
        const secondNote = load(state, noteRows, { id: 2, body: "second" });
        const label = load(state, labelRows, { id: 1, name: "urgent" });

        load(state, noteRows, { id: 3, body: "untouched" });
        firstNote.body = "edited";
        secondNote.body = "edited too";
        label.name = "renamed";
        reporter.report(state, { outcome: "completed" });

        const [changedWarning] = await warningsWritten(transport);

        expect(changedWarning?.message).toStartWith("The unit of work ended with 3 tracked objects changed but never staged");
        expect(changedWarning?.context).toEqual({ changedObjectCount: 3, changedObjectsByTable: { notes: 2, labels: 1 } });
    }));

    test.each([
        [false, false, true],
        [false, true, true],
        [true, false, false],
        [true, true, true],
    ] as const)("production: %p, unstaged changes in production: %p — reported: %p", inTestRequestScope(async (isProductionEnvironment, warnUnstagedChangesInProduction, isReported) => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder({ isProductionEnvironment, warnUnstagedChangesInProduction });
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        loadedNote.body = "edited";
        reporter.report(state, { outcome: "completed" });

        expect(await unstagedChangeReports(transport)).toEqual(isReported ? [{ changedObjectCount: 1, changedObjectsByTable: { notes: 1 } }] : []);
    }));

    test("a changed object that is staged is reported only among the staged writes, never as changed but never staged", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        loadedNote.body = "edited";
        state.stage(loadedNote, noteRows);
        reporter.report(state, { outcome: "completed" });

        expect(await unstagedChangeReports(transport)).toEqual([]);
        expect(await stagedWriteReports(transport)).toEqual([{ stagedWriteCount: 1, stagedWritesByTable: { notes: 1 } }]);
    }));

    test("a change undone before the scope ends leaves nothing to report, since the object is compared with its snapshot", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        loadedNote.body = "edited";
        loadedNote.body = "first";
        reporter.report(state, { outcome: "completed" });

        expect(await warningsWritten(transport)).toEqual([]);
    }));

    // Regression: the snapshot held a Date inside a document by reference,
    // so a date edited in place changed the snapshot with it and was
    // never reported.
    test("a Date edited in place inside a tracked object's document is a change, and an object whose date is left alone is not", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const editedReminder = load(state, reminderRows, { id: 1, schedule: { at: new Date(Date.UTC(2026, 9, 1, 10)) } });

        load(state, reminderRows, { id: 2, schedule: { at: new Date(Date.UTC(2026, 9, 1, 10)) } });
        editedReminder.schedule.at.setUTCHours(15);
        reporter.report(state, { outcome: "completed" });

        expect(await unstagedChangeReports(transport)).toEqual([{ changedObjectCount: 1, changedObjectsByTable: { reminders: 1 } }]);
    }));
});

describe("ScopeEndReporter: after-commit callbacks no commit took", () => {
    test("one callback still waiting when the scope completes is reported in the singular, pointing at commit() and transactional()'s option", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const ranCallbacks: string[] = [];

        queueCallback(state, ranCallbacks, "the welcome email");
        reporter.report(state, { outcome: "completed" });

        expect(await warningsWritten(transport)).toEqual([{
            message: "The unit of work ended with 1 after-commit callback still waiting, so it never ran: afterCommit() " +
                "runs a callback after the next commit(), and no commit followed it. Call commit() after queuing a " +
                "callback, or pass it as transactional()'s afterCommit option.",
            context: { waitingCallbackCount: 1 },
        }]);
        expect(ranCallbacks).toEqual([]);
    }));

    test("every waiting callback counts, in the plural", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const ranCallbacks: string[] = [];

        queueCallback(state, ranCallbacks, "the welcome email");
        queueCallback(state, ranCallbacks, "the audit entry");
        reporter.report(state, { outcome: "completed" });

        const [callbackWarning] = await warningsWritten(transport);

        expect(callbackWarning?.message).toStartWith("The unit of work ended with 2 after-commit callbacks still waiting, so they never ran");
        expect(callbackWarning?.message).toContain("no commit followed them");
        expect(callbackWarning?.context).toEqual({ waitingCallbackCount: 2 });
    }));

    test.each([
        [false, false],
        [false, true],
        [true, false],
        [true, true],
    ] as const)("is reported whatever the environment and setting (production: %p, unstaged changes in production: %p)", inTestRequestScope(async (isProductionEnvironment, warnUnstagedChangesInProduction) => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder({ isProductionEnvironment, warnUnstagedChangesInProduction });

        queueCallback(state, [], "the welcome email");
        reporter.report(state, { outcome: "completed" });

        expect(await waitingCallbackReports(transport)).toEqual([{ waitingCallbackCount: 1 }]);
    }));

    test("a callback a commit took has left the queue, so nothing is reported", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();

        queueCallback(state, [], "the welcome email");
        state.takeAfterCommitCallbacks(state.captureAfterCommitCallbacks());
        reporter.report(state, { outcome: "completed" });

        expect(await warningsWritten(transport)).toEqual([]);
    }));

    test("discard() drops the waiting callbacks on purpose, so nothing is reported", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();

        queueCallback(state, [], "the welcome email");
        state.discard();
        reporter.report(state, { outcome: "completed" });

        expect(await warningsWritten(transport)).toEqual([]);
    }));

    test("clear() keeps the waiting callbacks for the next commit, so with none following they are still reported", inTestRequestScope(async () => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();

        queueCallback(state, [], "the welcome email");
        state.clear();
        reporter.report(state, { outcome: "completed" });

        expect(await waitingCallbackReports(transport)).toEqual([{ waitingCallbackCount: 1 }]);
    }));
});

describe("ScopeEndReporter: a scope that failed", () => {
    test.each([...FAILURE_REASONS])("reports nothing when the scope failed with %s, though writes were staged, objects changed and callbacks left waiting", inTestRequestScope(async (reason) => {
        const transport = captureLogs();
        const { state, reporter } = scopeUnder();
        const loadedNote = load(state, noteRows, { id: 1, body: "first" });

        loadedNote.body = "edited";
        state.stage(state.own({ body: "unsaved" }, null), noteRows);
        queueCallback(state, [], "the welcome email");
        reporter.report(state, { outcome: "failed", reason: reason });

        expect(await warningsWritten(transport)).toEqual([]);
    }));
});

describe("ScopeEndReporter: what the warnings carry", () => {
    test("names tables and counts, never a key, a cell or a snapshot value", inTestRequestScope(async () => {
        const transport = captureLogs();
        const sentinels = new RedactionSentinels();
        const { state, reporter } = scopeUnder();
        const loadedCode = load(state, codeRows, { code: sentinels.plant("loaded key"), meaning: sentinels.plant("loaded cell") });

        loadedCode.meaning = sentinels.plant("changed cell");
        state.stage(state.own({ code: sentinels.plant("staged key"), meaning: sentinels.plant("staged cell") }, null), codeRows);
        queueCallback(state, [], "the welcome email");
        reporter.report(state, { outcome: "completed" });

        // Every warning was written, so the scan below reads something.
        expect(await stagedWriteReports(transport)).toEqual([{ stagedWriteCount: 1, stagedWritesByTable: { codes: 1 } }]);
        expect(await unstagedChangeReports(transport)).toEqual([{ changedObjectCount: 1, changedObjectsByTable: { codes: 1 } }]);
        expect(await waitingCallbackReports(transport)).toEqual([{ waitingCallbackCount: 1 }]);
        sentinels.assertAbsentFromLogRecords(transport.records());
    }));
});
