import { describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { LogFileReader } from "../Support/LogFileReader";
import type { LoggedEntry } from "../Support/LogFileReader";

/**
 * The request's id on what a streamed response's producer logs, over a
 * real socket. A producer runs after its handler has returned, while the
 * body is still being sent, so the id must reach it through the request
 * scope the server re-enters around the producer, not through the
 * handler's own call.
 *
 * The scenario's route (`GET /stream/logged`) writes a chunk, waits,
 * then logs a record naming the label it was asked with, and the app logs
 * every record as JSON lines to a file, which `LogFileReader` reads back.
 */

const PRODUCER_MESSAGE = "The producer logged from inside the stream.";

/** Composes `minimal-app` with the streaming route and a JSON log file. */
function composeStreamLogApp(): Promise<string>
{
    return FeatureFixtureComposer.compose("minimal-app", {
        "modules/StreamLog/StreamLogModule.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-streamed-request-ids", "modules/StreamLog/StreamLogModule.ts"),
        },
        "modules/StreamLog/Interface/Routes/stream-log.routes.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-streamed-request-ids", "modules/StreamLog/Interface/Routes/stream-log.routes.ts"),
        },
        "config/logging.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("http-lifecycle", "logging-file-json.ts"),
        },
    });
}

/** The producer's records for each label, read once both have been written. */
async function producerRecordsByLabel(logFile: string, labels: readonly string[]): Promise<ReadonlyMap<string, LoggedEntry>>
{
    const records = new Map<string, LoggedEntry>();

    for (const label of labels)
    {
        const throughLabel = await LogFileReader.entriesThrough(
            logFile,
            `the producer's record for '${label}'`,
            (entry) => entry.message === PRODUCER_MESSAGE && entry.context["label"] === label
        );
        const record = throughLabel.at(-1);

        if (record !== undefined)
        {
            records.set(label, record);
        }
    }

    return records;
}

describe("request ids on what a streamed response logs (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    test("a record a streamed response's producer logs, after its handler returned, carries the request's id", async () =>
    {
        const root = await composeStreamLogApp();
        const app = await FeatureApp.serve(root);

        const response = await app.fetch("/stream/logged?label=alone");
        const body = await response.text();
        const records = await producerRecordsByLabel(joinPath(root, "storage/logs/app.log"), ["alone"]);

        expect(body).toBe("first-second");
        expect(response.headers.get("X-Request-Id")).not.toBeNull();
        expect(records.get("alone")?.extra["requestId"]).toBe(response.headers.get("X-Request-Id") ?? "no id");
    });

    test("two streams in flight at once each log their own request's id, never the other's", async () =>
    {
        const root = await composeStreamLogApp();
        const app = await FeatureApp.serve(root);

        const [first, second] = await Promise.all([
            app.fetch("/stream/logged?label=first"),
            app.fetch("/stream/logged?label=second"),
        ]);

        await Promise.all([first.text(), second.text()]);

        const records = await producerRecordsByLabel(joinPath(root, "storage/logs/app.log"), ["first", "second"]);
        const firstId = first.headers.get("X-Request-Id");
        const secondId = second.headers.get("X-Request-Id");

        expect(firstId).not.toBe(secondId);
        expect(records.get("first")?.extra["requestId"]).toBe(firstId ?? "no id");
        expect(records.get("second")?.extra["requestId"]).toBe(secondId ?? "no id");
    });
});
