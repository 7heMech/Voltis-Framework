import { describe, expect, test } from "bun:test";

import { HttpKernelDefinition } from "#voltis/modules/Http/HttpKernelDefinition";
import { ConvertEmptyStringsToNull } from "#voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";
import { TrimStrings } from "#voltis/modules/Http/Inputs/Transforms/TrimStrings";
import type { ApplicationKernels } from "#voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * The JSON body limits over a real socket, under the input transforms a
 * new app's kernel lists. One nested body inside the byte limit held a
 * served app's one thread for seconds in those transforms, so every
 * other request waited, and a body nested 100,000 deep answered 500.
 * This file pins what the assembled app answers now: a `400
 * malformed_input` for a body past a limit, quickly, telling the client
 * which limit and not its setting; the default limits applying with no
 * `jsonBody` block; a body inside them reaching the handler transformed;
 * and the limits a `config/http.ts` sets reaching the request. The
 * guard's own cases are in `JsonBodyShapeGuard.test.ts`.
 */

/** The transforms the starter's `bootstrap/HttpKernel.ts` lists, in its order. */
class StarterTransformsHttpKernel extends HttpKernelDefinition
{
    protected override readonly inputTransforms = [TrimStrings, ConvertEmptyStringsToNull];
}

function starterKernels(): ApplicationKernels
{
    return { http: new StarterTransformsHttpKernel() };
}

async function serveWithSmallLimits(): Promise<FeatureApp>
{
    const applicationRoot = await FeatureFixtureComposer.compose("input-transforms", {
        "config/http.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("json-body-limits", "http-small-json-body-limits.ts"),
        },
    });

    return FeatureApp.serve(applicationRoot, { kernels: starterKernels() });
}

async function postJson(app: FeatureApp, bodyText: string): Promise<Response>
{
    return app.fetch("/echo", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: bodyText,
    });
}

describe("JSON body limits over the wire (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    describe("the default limits, with no jsonBody block", () =>
    {
        // Regression: this 609 KB body held the server for about ten seconds.
        test("4,000 nested objects around 200,000 empty strings are answered 400 malformed_input in well under two seconds", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: starterKernels() });
            const bodyText = `${'{"a":'.repeat(4_000)}[${Array.from({ length: 200_000 }, () => '""').join(",")}]${"}".repeat(4_000)}`;
            const started = performance.now();

            const response = await postJson(app, bodyText);
            const answer = await response.json() as { code: string; message: string };

            expect(performance.now() - started).toBeLessThan(2_000);
            expect(response.status).toBe(400);
            expect(answer.code).toBe("malformed_input");
            expect(answer.message).toContain("The request body nests arrays and objects more deeply than this server accepts.");
            expect(answer.message).not.toContain("http.jsonBody");
        }, 30_000);

        // Regression: a later walk overflowed the call stack and the request answered 500.
        test("a body nested 100,000 deep is answered 400, not 500", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: starterKernels() });

            const response = await postJson(app, `${"[".repeat(100_000)}${"]".repeat(100_000)}`);

            expect(response.status).toBe(400);
            expect((await response.json() as { code: string }).code).toBe("malformed_input");
        }, 30_000);

        test("a nested body inside the limits reaches the handler, trimmed and with empty strings made null", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: starterKernels() });

            const response = await postJson(app, JSON.stringify({ user: { name: "  Ada  ", tags: ["  admin  ", ""] } }));

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ user: { name: "Ada", tags: ["admin", null] } });
        });
    });

    describe("the limits config/http.ts sets", () =>
    {
        test("reach the request: a body at the depth limit is answered, one level past it is refused", async () =>
        {
            const app = await serveWithSmallLimits();

            expect((await postJson(app, JSON.stringify({ a: { b: ["x"] } }))).status).toBe(200);
            expect((await postJson(app, JSON.stringify({ a: { b: [["x"]] } }))).status).toBe(400);
        });

        test("reach the request: a body at the value limit is answered, one value more is refused", async () =>
        {
            const app = await serveWithSmallLimits();

            // An object, an array and four strings: six values.
            expect((await postJson(app, JSON.stringify({ list: ["a", "b", "c", "d"] }))).status).toBe(200);

            const refused = await postJson(app, JSON.stringify({ list: ["a", "b", "c", "d", "e"] }));

            expect(refused.status).toBe(400);
            expect((await refused.json() as { message: string }).message).toContain("holds more values than this server accepts");
        });
    });
});
