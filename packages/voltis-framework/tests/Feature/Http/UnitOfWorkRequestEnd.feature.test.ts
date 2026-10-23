import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry } from "../Support/LogFileReader";
import { UnitOfWorkAppFixture } from "../Support/UnitOfWorkAppFixture";

/**
 * The unit of work's report at a request's end, through a booted app
 * and the real HTTP kernel: the disposal listener a real boot wires
 * onto every request's store, which the module tiers cannot show.
 *
 * Every request here stages a journal entry and never commits it. One
 * that ends completed warns that the write was never committed, naming
 * its table and count and no value; one that ends failed stays silent,
 * since its staged write was abandoned with it: a throw, a client that
 * left a streamed response, a shutdown that ended one. A buffered
 * handler that finishes after its client left still ends completed, so
 * its forgotten commit still warns.
 *
 * Each request names itself by a key, and the fixture's witness logs
 * one record carrying it when the request's scope ends, after whatever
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

describe("the unit of work's report at a request's end, through the HTTP kernel (feature)", () => {
    FeatureTestHarness.installIsolation();

    test("a request that completes with a write it staged and never committed warns once, naming the table and the count and no value", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.serve(applicationRoot);
        const stagedTitle = "journal-staged-title-sentinel";

        const response = await featureApp.fetch("/journal/staged?key=completed", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ title: stagedTitle }),
        });
        const entries = await entriesThroughScopeEnd(applicationRoot, "completed");
        const warnings = stagedWriteWarnings(entries);

        expect(response.status).toBe(200);
        expect(scopeOutcomeOf(entries, "completed")).toEqual({ outcome: "completed", reason: null });
        expect(warnings).toHaveLength(1);
        expect(warnings[0]?.message).toContain("The unit of work ended with 1 staged write that was never committed");
        expect(warnings[0]?.context).toEqual({ stagedWriteCount: 1, stagedWritesByTable: { journal_entries: 1 } });
        expect(await readFile(UnitOfWorkAppFixture.logFilePath(applicationRoot), "utf-8")).not.toContain(stagedTitle);
    });

    test("a request whose handler throws after staging stays silent: its staged write was abandoned with it", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.serve(applicationRoot);

        const response = await featureApp.fetch("/journal/staged-then-throw?key=threw", { method: "POST" });
        const entries = await entriesThroughScopeEnd(applicationRoot, "threw");

        expect(response.status).toBe(500);
        expect(scopeOutcomeOf(entries, "threw")).toEqual({ outcome: "failed", reason: "threw" });
        expect(stagedWriteWarnings(entries)).toEqual([]);
    });

    test("a client that leaves a streamed response leaves its request silent: the stream settles as a disconnect", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.serve(applicationRoot);
        const clientAbort = new AbortController();

        const response = await featureApp.fetch("/journal/staged-stream?key=disconnected", { signal: clientAbort.signal });
        const firstChunk = await response.body?.getReader().read();

        // The first chunk is on the wire, so the producer runs: the client
        // leaves mid-stream.
        clientAbort.abort();

        const entries = await entriesThroughScopeEnd(applicationRoot, "disconnected");

        expect(new TextDecoder().decode(firstChunk?.value)).toBe("staged\n");
        expect(scopeOutcomeOf(entries, "disconnected")).toEqual({ outcome: "failed", reason: "disconnected" });
        expect(stagedWriteWarnings(entries)).toEqual([]);
    });

    test("a shutdown that ends a request's event stream leaves the request silent: the stream settles as cut off by the shutdown", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.serve(applicationRoot);

        const response = await featureApp.fetch("/journal/staged-events?key=shutdown");
        const firstEvent = await response.body?.getReader().read();

        // The first event is on the wire, so the producer runs: the
        // server shuts down beneath it.
        await featureApp.app.shutdown();

        const entries = await entriesThroughScopeEnd(applicationRoot, "shutdown");

        expect(new TextDecoder().decode(firstEvent?.value)).toContain("event: staged");
        expect(scopeOutcomeOf(entries, "shutdown")).toEqual({ outcome: "failed", reason: "shutdown" });
        expect(stagedWriteWarnings(entries)).toEqual([]);
    });

    test("a buffered handler that finishes after its client left still warns: it returned without committing what it staged", async () => {
        const applicationRoot = await UnitOfWorkAppFixture.compose();
        const featureApp = await FeatureApp.serve(applicationRoot);
        const clientAbort = new AbortController();

        const pendingResponse = featureApp.fetch("/journal/staged-outliving-client?key=outlived", {
            method: "POST",
            signal: clientAbort.signal,
        }).then(() => "answered", () => "aborted");

        // Leave only once the handler has staged its entry and waits.
        await LogFileReader.entriesThrough(
            UnitOfWorkAppFixture.logFilePath(applicationRoot),
            "the handler waiting for its client",
            (entry) => entry.message === "The handler is waiting for its client to leave." && entry.context["key"] === "outlived"
        );
        clientAbort.abort();

        const entries = await entriesThroughScopeEnd(applicationRoot, "outlived");

        expect(await pendingResponse).toBe("aborted");
        expect(scopeOutcomeOf(entries, "outlived")).toEqual({ outcome: "completed", reason: null });
        expect(stagedWriteWarnings(entries)).toHaveLength(1);
    });
});
