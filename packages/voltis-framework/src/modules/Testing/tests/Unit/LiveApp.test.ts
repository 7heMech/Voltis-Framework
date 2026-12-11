import { describe, expect, spyOn, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";

import { DatabaseConfigInvalidError } from "@voltis/modules/Database/Errors/DatabaseConfigInvalidError";
import { Application } from "@voltis/modules/System/Application";
import { LiveApp } from "@voltis/modules/Testing/Internal/Database/LiveApp";
import { QueueLiveApp } from "@voltis/modules/Testing/Internal/Queue/QueueLiveApp";
import type { DatabaseConfigShape } from "@voltis/modules/Database/Config/DatabaseConfig";

/**
 * The live tier's composed application, without a server: the
 * `config/database.ts` it generates, the base's own file it keeps for
 * `null`, the committed overrides it lays at their paths, the files a
 * base says every composition adds, and the teardown that shuts down
 * every application booted through it, surfacing every failure once
 * all have settled. The apps here boot over the base's no-database
 * configuration, so nothing reaches a database.
 */

const LIVE_APP_ROOT_PATH = fileURLToPath(new URL("../../../Database/tests/fixtures/live-app", import.meta.url));

const GENERATED_CONFIG: DatabaseConfigShape = {
    default: "primary",
    bootCheck: "off",
    connections: {
        primary: { driver: "postgres", host: "127.0.0.1", port: 5432, database: "voltis_unit", username: "voltis", password: "secret" },
    },
};

/**
 * The `databaseConfig` a composed root's generated file exports,
 * imported as the boot would import it.
 */
async function importedDatabaseConfig(composedRoot: string): Promise<unknown>
{
    const configModule = await import(joinPath(composedRoot, "config/database.ts")) as { readonly databaseConfig: unknown };

    return configModule.databaseConfig;
}

describe("LiveApp", () => {
    LiveApp.installTeardown();

    describe("compose()", () => {
        test("generates config/database.ts from the configuration given, under a header naming it generated", async () => {
            const composedRoot = await LiveApp.compose(GENERATED_CONFIG);
            const generatedSource = await readFile(joinPath(composedRoot, "config/database.ts"), "utf-8");

            expect(generatedSource.split("\n")[0]).toBe(
                "// Composed over `live-app` as `config/database.ts` (generated from the live harness coordinates)."
            );
            expect(await importedDatabaseConfig(composedRoot)).toEqual(GENERATED_CONFIG);
        });

        test("keeps the base fixture's own config/database.ts, the no-database state, when given null", async () => {
            const composedRoot = await LiveApp.compose(null);

            expect(await readFile(joinPath(composedRoot, "config/database.ts"), "utf-8")).toBe(
                await readFile(joinPath(LIVE_APP_ROOT_PATH, "config/database.ts"), "utf-8")
            );
        });

        test("lays each committed override at its own path in the app, beside an override the scenario names itself", async () => {
            const moduleFile = "modules/Registration/RegistrationModule.ts";
            const composedRoot = await LiveApp.compose(null, {
                ...LiveApp.overridesAtTheirPaths([moduleFile]),
                "config/app.ts": { copyFrom: LiveApp.overridePath("app-production.ts") },
            });

            expect(await readFile(joinPath(composedRoot, moduleFile), "utf-8")).toBe(
                await readFile(joinPath(LIVE_APP_ROOT_PATH, "overrides", moduleFile), "utf-8")
            );
            expect(await readFile(joinPath(composedRoot, "config/app.ts"), "utf-8")).toBe(
                await readFile(joinPath(LIVE_APP_ROOT_PATH, "overrides/app-production.ts"), "utf-8")
            );
        });
    });

    describe("composeFrom()", () => {
        // A base of its own: one module's fixtures, in a directory the
        // default composer does not read from.
        const QUEUE_BASE_ROOT_PATH = fileURLToPath(new URL("../../../Queue/tests/fixtures/queue-live-app", import.meta.url));

        test("composes another module's base, its generated config/database.ts headed with that base's name", async () => {
            const composedRoot = await LiveApp.composeFrom(QueueLiveApp.BASE, GENERATED_CONFIG);
            const generatedSource = await readFile(joinPath(composedRoot, "config/database.ts"), "utf-8");

            expect(generatedSource.split("\n")[0]).toBe(
                "// Composed over `queue-live-app` as `config/database.ts` (generated from the live harness coordinates)."
            );
            expect(await importedDatabaseConfig(composedRoot)).toEqual(GENERATED_CONFIG);
            expect(await readFile(joinPath(composedRoot, "config/queue.ts"), "utf-8")).toBe(
                await readFile(joinPath(QUEUE_BASE_ROOT_PATH, "config/queue.ts"), "utf-8")
            );
        });

        test("composes each base from its own directory, so live-app's files never reach another base's app", async () => {
            const queueRoot = await LiveApp.composeFrom(QueueLiveApp.BASE, null);
            const databaseRoot = await LiveApp.compose(null);

            expect(existsSync(joinPath(queueRoot, "modules/Probe/Application/Jobs/NoteJob.ts"))).toBe(true);
            expect(existsSync(joinPath(queueRoot, "modules/Probe/Interface/Commands/DatabaseProbeCommand.ts"))).toBe(false);
            expect(existsSync(joinPath(databaseRoot, "modules/Probe/Interface/Commands/DatabaseProbeCommand.ts"))).toBe(true);
            expect(existsSync(joinPath(databaseRoot, "modules/Probe/Application/Jobs/NoteJob.ts"))).toBe(false);
        });

        test("adds the files the base says every composition adds: the queue fixture's package.json, which its committed tree does not hold", async () => {
            // The `queue:start` and `server:*` commands refuse a folder with no
            // package.json as not an app root, so every composition must have one.
            const composedRoot = await LiveApp.composeFrom(QueueLiveApp.BASE, null);

            expect(await readFile(joinPath(composedRoot, "package.json"), "utf-8")).toBe(
                await readFile(joinPath(QUEUE_BASE_ROOT_PATH, "overrides/app-root-package.json"), "utf-8")
            );
            expect(existsSync(joinPath(QUEUE_BASE_ROOT_PATH, "package.json"))).toBe(false);
        });

        test("lets a case's own override of a path replace the file the base adds there", async () => {
            const caseOwnPackageJson = "{ \"name\": \"a-case-of-its-own\" }\n";
            const composedRoot = await LiveApp.composeFrom(QueueLiveApp.BASE, null, {
                "package.json": { inlineSource: caseOwnPackageJson },
            });

            expect(await readFile(joinPath(composedRoot, "package.json"), "utf-8")).toBe(caseOwnPackageJson);
        });

        test("names an override's path under the base it is given, and under live-app without one", () => {
            expect(LiveApp.overridePath("config/app.ts", QueueLiveApp.BASE)).toBe(joinPath(QUEUE_BASE_ROOT_PATH, "overrides", "config/app.ts"));
            expect(LiveApp.overridePath("config/app.ts")).toBe(joinPath(LIVE_APP_ROOT_PATH, "overrides", "config/app.ts"));
            expect(LiveApp.overridesAtTheirPaths(["config/app.ts"], QueueLiveApp.BASE)).toEqual({
                "config/app.ts": { copyFrom: joinPath(QUEUE_BASE_ROOT_PATH, "overrides", "config/app.ts") },
            });
        });
    });

    describe("shutdownAll()", () => {
        test("shuts down every application booted since the last call, and a second call has none left to shut down", async () => {
            const shutDownApplications: string[] = [];
            const firstApplication = await LiveApp.boot(await LiveApp.compose(null));
            const secondApplication = await LiveApp.boot(await LiveApp.compose(null));

            firstApplication.onShutdown(() => { shutDownApplications.push("first"); });
            secondApplication.onShutdown(() => { shutDownApplications.push("second"); });

            await LiveApp.shutdownAll();
            await LiveApp.shutdownAll();

            expect(shutDownApplications.toSorted()).toEqual(["first", "second"]);
        });

        test("an application whose boot fails is still shut down, since it is tracked before it boots", async () => {
            const bootFailure = await LiveApp.boot(
                await LiveApp.compose({ default: "absent", bootCheck: "off", connections: {} })
            ).then(() => null, (rejection: unknown) => rejection);
            const shutdownSpy = spyOn(Application.prototype, "shutdown");

            try
            {
                await LiveApp.shutdownAll();

                expect(bootFailure).toBeInstanceOf(DatabaseConfigInvalidError);
                expect(shutdownSpy).toHaveBeenCalledTimes(1);
            }
            finally
            {
                shutdownSpy.mockRestore();
            }
        });

        test("a shutdown that fails leaves the others to settle, and its failure is rethrown once all have", async () => {
            const shutDownApplications: string[] = [];
            const failingApplication = await LiveApp.boot(await LiveApp.compose(null));
            const settlingApplication = await LiveApp.boot(await LiveApp.compose(null));

            failingApplication.onShutdown(() => { throw new Error("the case's own shutdown callback failed"); });
            settlingApplication.onShutdown(() => { shutDownApplications.push("settling"); });

            const failure = await LiveApp.shutdownAll().then(
                () => null,
                (rejection: unknown) => rejection
            );

            expect(failure).toBeInstanceOf(AggregateError);
            expect((failure as AggregateError).message).toBe(
                "LiveApp.shutdownAll: 1 of 2 application(s) failed to shut down cleanly."
            );
            expect((failure as AggregateError).errors).toHaveLength(1);
            expect(shutDownApplications).toEqual(["settling"]);
        });
    });

    describe("serve()", () => {
        test("binds the application's server, which the teardown stops", async () => {
            const application = await LiveApp.serve(await LiveApp.compose(null));
            const routeUrl = new URL("/no-such-route", application.serverUrl);
            const servedResponse = await fetch(routeUrl);

            expect(servedResponse.status).toBe(404);

            await LiveApp.shutdownAll();

            const afterShutdown = await fetch(routeUrl).then(
                () => "answered",
                () => "refused"
            );

            expect(afterShutdown).toBe("refused");
        });
    });
});
