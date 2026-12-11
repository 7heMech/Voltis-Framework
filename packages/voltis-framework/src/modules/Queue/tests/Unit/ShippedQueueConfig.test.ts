import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Duration } from "#voltis/modules/DateTime/Duration";
import { LeaseLost } from "#voltis/modules/Job/Enums/LeaseLost";
import { QueueSettings } from "#voltis/modules/Queue/QueueSettings";
import { RuntimeImportGraph } from "#voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * `config/queue.ts` of the create-voltis template, which a new app
 * starts from, and the example app's.
 *
 * The Queue framework module has no `config()` hook, so a default lives
 * in a named constant on `QueueSettings` and the template writes each
 * one out, so a new app sees every setting it can change at the value
 * it would get without it. The template reads its default connection
 * from `QUEUE_CONNECTION`, which its env schema must declare, or
 * `env()` would never see it.
 *
 * Both files import `voltis/queue` for a type only. The example app's
 * values are its own: `System/tests/Unit/ShippedConfigSettings.test.ts`
 * holds its file to naming every setting the template's names.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

const TEMPLATE_QUEUE_CONFIG_PATH = "packages/create-voltis/template/config/queue.ts";

const SHIPPED_QUEUE_CONFIG_PATHS = [
    TEMPLATE_QUEUE_CONFIG_PATH,
    "apps/example-app/config/queue.ts",
] as const;

const TEMPLATE_ENV_SCHEMA_PATH = "packages/create-voltis/template/env.schema.ts";

/** The Duration factories a shipped setting is written with, by the unit its name ends in. */
const DURATION_FACTORIES: Readonly<Record<string, (amount: number) => Duration>> = {
    Milliseconds: (amount) => Duration.ofMilliseconds(amount),
    Seconds: (amount) => Duration.ofSeconds(amount),
    Minutes: (amount) => Duration.ofMinutes(amount),
    Hours: (amount) => Duration.ofHours(amount),
    Days: (amount) => Duration.ofDays(amount),
};

/** The text written after `<settingName>: ` on its own line, up to its trailing comma. */
function writtenValueOf(shippedConfig: string, settingName: string): string
{
    const settingLine = new RegExp(`\\n\\s+${settingName}: ([^\\n]+),\\n`, "u").exec(shippedConfig);

    if (settingLine?.[1] === undefined)
    {
        throw new Error(`The shipped config/queue.ts writes no '${settingName}' setting on a line of its own.`);
    }

    return settingLine[1];
}

/** The length, in milliseconds, of a Duration a shipped setting is written as (`Duration.ofSeconds(60)`). */
function millisecondsWrittenFor(shippedConfig: string, settingName: string): number
{
    return millisecondsOfWrittenDuration(writtenValueOf(shippedConfig, settingName));
}

function millisecondsOfWrittenDuration(writtenDuration: string): number
{
    const durationCall = /^Duration\.of(\w+)\((\d+)\)$/u.exec(writtenDuration);
    const factory = durationCall?.[1] === undefined ? undefined : DURATION_FACTORIES[durationCall[1]];

    if (durationCall?.[2] === undefined || factory === undefined)
    {
        throw new Error(`'${writtenDuration}' is not a Duration written in one unit.`);
    }

    return factory(Number(durationCall[2])).toMilliseconds();
}

describe("the shipped config/queue.ts", () =>
{
    const templateConfig = readShippedFile(TEMPLATE_QUEUE_CONFIG_PATH);

    test("the template reads the default connection from QUEUE_CONNECTION, falling back to the sync connection it declares", () =>
    {
        expect(writtenValueOf(templateConfig, "default")).toBe("env<string>('QUEUE_CONNECTION', 'sync')");
        expect(templateConfig).toContain("\n        sync: { driver: 'sync' },\n");
    });

    test("the template's env schema declares QUEUE_CONNECTION, with the same default as the config's fallback", () =>
    {
        expect(readShippedFile(TEMPLATE_ENV_SCHEMA_PATH)).toContain("\n    QUEUE_CONNECTION: { type: 'string', default: 'sync' },\n");
    });

    test("the template writes out every optional setting at the default QueueSettings applies when it is absent", () =>
    {
        const defaults = QueueSettings.fromConfig({ default: "sync", connections: { sync: { driver: "sync" } } }, false, null);

        expect(writtenValueOf(templateConfig, "defaultQueue")).toBe(`'${QueueSettings.DEFAULT_QUEUE}'`);
        expect(Number(writtenValueOf(templateConfig, "maxAttempts"))).toBe(QueueSettings.DEFAULT_MAX_ATTEMPTS);
        expect(millisecondsWrittenFor(templateConfig, "timeout")).toBe(QueueSettings.DEFAULT_JOB_TIMEOUT_MS);
        expect(writtenValueOf(templateConfig, "onLeaseLost")).toBe("LeaseLost.Retry");
        expect(QueueSettings.DEFAULT_ON_LEASE_LOST).toBe(LeaseLost.Retry);
        expect(millisecondsWrittenFor(templateConfig, "lease")).toBe(QueueSettings.DEFAULT_LEASE_MS);
        expect(millisecondsWrittenFor(templateConfig, "pollInterval")).toBe(QueueSettings.DEFAULT_POLL_INTERVAL_MS);
        expect(millisecondsWrittenFor(templateConfig, "drainTimeout")).toBe(QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS);
        expect(millisecondsWrittenFor(templateConfig, "blockedThreadGrace")).toBe(QueueSettings.DEFAULT_BLOCKED_THREAD_GRACE_MS);
        expect(writtenValueOf(templateConfig, "enabled")).toBe(String(defaults.keepsFinishedJobs));
        expect(millisecondsWrittenFor(templateConfig, "retention")).toBe(QueueSettings.DEFAULT_FINISHED_JOB_RETENTION_MS);
    });

    test("the template writes out the default backoff, thirty seconds doubling up to an hour", () =>
    {
        const defaultBackoff = QueueSettings.fromConfig({ default: "sync", connections: { sync: { driver: "sync" } } }, false, null)
            .defaultBackoff.toPlainData();
        const writtenBackoff = /^Backoff\.exponential\(\{ from: (Duration\.\w+\(\d+\)), upTo: (Duration\.\w+\(\d+\)) \}\)$/u
            .exec(writtenValueOf(templateConfig, "backoff"));

        expect(writtenBackoff).not.toBeNull();
        expect(defaultBackoff).toEqual({
            kind: "exponential",
            fromMs: millisecondsOfWrittenDuration(writtenBackoff?.[1] ?? ""),
            upToMs: millisecondsOfWrittenDuration(writtenBackoff?.[2] ?? ""),
        });
    });

    test("both shipped configs import voltis/queue for types only, since loading the barrel at config load would evaluate the queue and its drivers", () =>
    {
        for (const shippedPath of SHIPPED_QUEUE_CONFIG_PATHS)
        {
            const queueImports = [...readShippedFile(shippedPath).matchAll(/^import (.+) from 'voltis\/queue';$/gmu)].map((line) => line[1] ?? "");

            expect(queueImports.length).toBeGreaterThan(0);
            expect(queueImports.filter((importedNames) => importedNames.startsWith("type {") === false)).toEqual([]);
        }

        // The pin above matters because the barrel is heavy: it reaches
        // the manager, and through it the Database module.
        const graph = RuntimeImportGraph.ofFramework();
        const barrelClosure = graph.runtimeClosureOf(join(graph.modulesRoot, "Queue/main.ts"));

        expect(barrelClosure).toContain("Queue/QueueManager.ts");
        expect(barrelClosure.some((modulesRelativePath) => modulesRelativePath.startsWith("Database/"))).toBe(true);
    });
});
