import { describe, expect, test } from "bun:test";
import type { FixtureOverrides } from "#voltis/modules/Testing/Internal/Fixtures/FixtureComposer";
import { KeepAliveConnection } from "#voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import type { RawHttpResponse } from "#voltis/modules/Testing/Internal/Http/KeepAliveConnection";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * The trailing-slash redirect over a real socket, with each request line
 * sent exactly as written. A path that starts with `//` once matched a
 * route whose first segments are dynamic, and the redirect answered with
 * `Location: //evil.example`, another site's address, from a link on the
 * app's own domain. A client library can collapse `//` before a request
 * is sent, which hides the redirect, so these cases write the request line
 * by hand. The app is `minimal-app` with the `Projects` module of the
 * `trailing-slash-redirect` fixture, which registers `/:owner/:project` and
 * `/**`. The kernel-level cases are in
 * `Http/tests/Routing/Integration/TrailingSlashRedirectOrigin.test.ts`.
 */

const PROJECTS_MODULE_FILES: readonly string[] = [
    "modules/Projects/ProjectsModule.ts",
    "modules/Projects/Interface/Routes/projects.routes.ts",
];

async function serveProjectsApp(): Promise<FeatureApp>
{
    const overrides: FixtureOverrides = FeatureFixtureComposer.overridesAtTheirPaths("trailing-slash-redirect", PROJECTS_MODULE_FILES);

    return await FeatureApp.serve(await FeatureFixtureComposer.compose("minimal-app", overrides));
}

/** Sends `GET path` with its request line exactly as written, on a connection of its own, and reads the answer. */
async function sendRawGet(app: FeatureApp, path: string): Promise<RawHttpResponse>
{
    const connection = await KeepAliveConnection.open(Number(new URL(app.baseUrl).port));

    try
    {
        connection.sendGetRequest(path);

        return await connection.readNextResponse();
    }
    finally
    {
        connection.close();
    }
}

function statusOf(response: RawHttpResponse): number
{
    return Number(response.statusLine.split(" ")[1]);
}

/** The answer's `Location` header, or `null` when it has none. */
function locationOf(response: RawHttpResponse): string | null
{
    return /^location:\s*(.*)$/imu.exec(response.headerBlock)?.[1]?.trim() ?? null;
}

describe("the trailing-slash redirect over a real socket (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    test("a path that starts with two slashes answers 404 with no Location, whichever route shape it could reach", async () =>
    {
        const app = await serveProjectsApp();

        for (const path of ["//evil.example/", "//evil.example/?x=1", "//evil.example/a/b/"])
        {
            const response = await sendRawGet(app, path);

            expect({ path, status: statusOf(response), location: locationOf(response) })
                .toEqual({ path, status: 404, location: null });
        }
    });

    test("a request line with a backslash after the first slash answers 404 with no Location", async () =>
    {
        const app = await serveProjectsApp();
        const response = await sendRawGet(app, "/\\evil.example/");

        expect(statusOf(response)).toBe(404);
        expect(locationOf(response)).toBeNull();
    });

    test("an ordinary path with a trailing slash is still redirected to the path without it", async () =>
    {
        const app = await serveProjectsApp();
        const response = await sendRawGet(app, "/voltis/framework/");

        expect(statusOf(response)).toBe(308);
        expect(locationOf(response)).toBe("/voltis/framework");
    });
});
