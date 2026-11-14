import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { Duration } from "@voltis/modules/DateTime/Duration";
import { LeaseLost } from "@voltis/modules/Job/Enums/LeaseLost";
import { QueueSettings } from "@voltis/modules/Queue/QueueSettings";
import { RuntimeImportGraph } from "@voltis/modules/Testing/Internal/Boundaries/RuntimeImportGraph";

/**
 * Drift guard over the REAL shipped artefacts, not a fixture: the
 * create-voltis template is the canonical userland blueprint and the
 * example-app is its populated expression, and `config/queue.ts` is
 * maintained byte-identical between the two. The Queue framework module
 * has no `config()` hook, so a default lives in a named constant on
 * `QueueSettings` and the shipped file writes each one out, so an app
 * sees every setting it can change at the value it would get without it.
 * And the file reads its default connection from `QUEUE_CONNECTION`,
 * which both env schemas must declare, or `env()` would never see it.
 */

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

function readShippedFile(repositoryRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(repositoryRelativePath, repositoryRoot)), "utf-8");
}

const SHIPPED_QUEUE_CONFIG_PATHS = [
    "packages/create-voltis/template/config/queue.ts",
    "apps/example-app/config/queue.ts",
] as const;

const SHIPPED_ENV_SCHEMA_PATHS = [
    "packages/create-voltis/template/env.schema.ts",
    "apps/example-app/env.schema.ts",
] as const;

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

describe("shipped queue config parity", () =>
{
    test("the template's config/queue.ts and the example-app's are byte-identical", () =>
    {
        const [templateConfig, exampleAppConfig] = SHIPPED_QUEUE_CONFIG_PATHS.map(readShippedFile);

        expect(exampleAppConfig).toBe(templateConfig);
    });

    test("both shipped configs read the default connection from QUEUE_CONNECTION, falling back to the sync connection they declare", () =>
    {
        for (const shippedPath of SHIPPED_QUEUE_CONFIG_PATHS)
        {
            const shippedConfig = readShippedFile(shippedPath);

            expect(writtenValueOf(shippedConfig, "default")).toBe("env<string>('QUEUE_CONNECTION', 'sync')");
            expect(shippedConfig).toContain("\n        sync: { driver: 'sync' },\n");
        }
    });

    test("both env schemas declare QUEUE_CONNECTION, with the same default as the config's fallback", () =>
    {
        for (const schemaPath of SHIPPED_ENV_SCHEMA_PATHS)
        {
            expect(readShippedFile(schemaPath)).toContain("\n    QUEUE_CONNECTION: { type: 'string', default: 'sync' },\n");
        }
    });

    test("both shipped configs write out every optional setting at the default QueueSettings applies when it is absent", () =>
    {
        const defaults = QueueSettings.fromConfig({ default: "sync", connections: { sync: { driver: "sync" } } }, false, null);

        for (const shippedPath of SHIPPED_QUEUE_CONFIG_PATHS)
        {
            const shippedConfig = readShippedFile(shippedPath);

            expect(writtenValueOf(shippedConfig, "defaultQueue")).toBe(`'${QueueSettings.DEFAULT_QUEUE}'`);
            expect(Number(writtenValueOf(shippedConfig, "maxAttempts"))).toBe(QueueSettings.DEFAULT_MAX_ATTEMPTS);
            expect(millisecondsWrittenFor(shippedConfig, "timeout")).toBe(QueueSettings.DEFAULT_JOB_TIMEOUT_MS);
            expect(writtenValueOf(shippedConfig, "onLeaseLost")).toBe("LeaseLost.Retry");
            expect(QueueSettings.DEFAULT_ON_LEASE_LOST).toBe(LeaseLost.Retry);
            expect(millisecondsWrittenFor(shippedConfig, "lease")).toBe(QueueSettings.DEFAULT_LEASE_MS);
            expect(millisecondsWrittenFor(shippedConfig, "pollInterval")).toBe(QueueSettings.DEFAULT_POLL_INTERVAL_MS);
            expect(millisecondsWrittenFor(shippedConfig, "drainTimeout")).toBe(QueueSettings.DEFAULT_DRAIN_TIMEOUT_MS);
            expect(writtenValueOf(shippedConfig, "enabled")).toBe(String(defaults.keepsFinishedJobs));
            expect(millisecondsWrittenFor(shippedConfig, "retention")).toBe(QueueSettings.DEFAULT_FINISHED_JOB_RETENTION_MS);
        }
    });

    test("both shipped configs write out the default backoff, thirty seconds doubling up to an hour", () =>
    {
        const defaultBackoff = QueueSettings.fromConfig({ default: "sync", connections: { sync: { driver: "sync" } } }, false, null)
            .defaultBackoff.toPlainData();

        for (const shippedPath of SHIPPED_QUEUE_CONFIG_PATHS)
        {
            const writtenBackoff = /^Backoff\.exponential\(\{ from: (Duration\.\w+\(\d+\)), upTo: (Duration\.\w+\(\d+\)) \}\)$/u
                .exec(writtenValueOf(readShippedFile(shippedPath), "backoff"));

            expect(writtenBackoff).not.toBeNull();
            expect(defaultBackoff).toEqual({
                kind: "exponential",
                fromMs: millisecondsOfWrittenDuration(writtenBackoff?.[1] ?? ""),
                upToMs: millisecondsOfWrittenDuration(writtenBackoff?.[2] ?? ""),
            });
        }
    });

    test("both shipped configs import voltis/queue for a type only, since loading the barrel at config load would evaluate the queue and its drivers", () =>
    {
        for (const shippedPath of SHIPPED_QUEUE_CONFIG_PATHS)
        {
            const queueImports = [...readShippedFile(shippedPath).matchAll(/^import (.+) from 'voltis\/queue';$/gmu)].map((line) => line[1]);

            expect(queueImports).toEqual(["type { QueueConfigShape }"]);
        }

        // The pin above matters because the barrel is heavy: it reaches
        // the manager, and through it the Database module.
        const graph = RuntimeImportGraph.ofFramework();
        const barrelClosure = graph.runtimeClosureOf(join(graph.modulesRoot, "Queue/main.ts"));

        expect(barrelClosure).toContain("Queue/QueueManager.ts");
        expect(barrelClosure.some((modulesRelativePath) => modulesRelativePath.startsWith("Database/"))).toBe(true);
    });
});
