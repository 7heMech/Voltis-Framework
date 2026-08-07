import { describe, expect, test } from "bun:test";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureFixtureComposer } from "../Support/FeatureFixtureComposer";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";

/**
 * Black-box coverage of the assembled bracket-key input-expansion engine, driven
 * over a real loopback socket. Each case boots a composed app — `minimal-app`
 * plus an `Expand` module and a tiny-limits `config/http.ts` — whose routes echo
 * the parsed input straight back as JSON: `request.body.all()` for the form POST
 * path, `request.query.all()` for the query GET path. Whatever the expansion
 * engine produced (nested objects from `user[name]`, real arrays from `tags[]`)
 * is directly visible in the response and assertable end to end.
 *
 * The load-bearing facts this tier owns, which no unit test of
 * `BracketKeyExpander` can reach:
 *
 *  1. Expansion is actually wired onto BOTH parse surfaces on a real boot — a
 *     form body and a query string each come back expanded, not flat.
 *  2. The `bracketExpansion.maxDepth` / `maxFields` limits declared in the
 *     composed `config/http.ts` reach the engine: a request that breaches THOSE
 *     specific numbers is rejected with `400 malformed_input`. The override sets
 *     deliberately small limits (maxDepth 4, maxFields 8) so the breach is cheap
 *     and proves the config → limit wiring rather than the framework defaults.
 *
 * The exhaustive grammar matrix (sparse indices, named-segment coercion,
 * prototype-pollution neutralisation, malformed-key verbatim storage, the `[]`
 * append cursor, …) is owned by the `BracketKeyExpander` unit suite and is
 * deliberately NOT re-run over the wire here — the feature tier proves only the
 * assembled surface.
 */
async function serveExpansionApp(): Promise<FeatureApp>
{
    const applicationRoot = await FeatureFixtureComposer.compose("minimal-app", {
        "config/http.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("input-expansion", "http-tiny-bracket-limits.ts"),
        },
        "modules/Expand/ExpandModule.ts": {
            copyFrom: FeatureFixtureComposer.overridePath("input-expansion", "modules/Expand/ExpandModule.ts"),
        },
        "modules/Expand/Interface/Controllers/ExpandController.ts": {
            copyFrom: FeatureFixtureComposer.overridePath(
                "input-expansion",
                "modules/Expand/Interface/Controllers/ExpandController.ts"
            ),
        },
        "modules/Expand/Interface/Routes/expand.routes.ts": {
            copyFrom: FeatureFixtureComposer.overridePath(
                "input-expansion",
                "modules/Expand/Interface/Routes/expand.routes.ts"
            ),
        },
    });

    return FeatureApp.serve(applicationRoot);
}

describe("Bracket-key input expansion over the wire (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    // A failing-expansion request must come back as the framework's stable JSON
    // error envelope, not the HTML error page. The negotiated renderer keys off
    // `wantsJson()`, so an explicit JSON Accept header pins the `{ code, message }`
    // body shape these assertions read.
    const ACCEPT_JSON = { Accept: "application/json" } as const;

    test("POST /expand (x-www-form-urlencoded) — nested keys and repeated [] keys expand into objects and arrays in the echoed body", async () =>
    {
        const app = await serveExpansionApp();

        // `user[name]` / `user[age]` must nest under one `user` object, and the
        // two `tags[]` entries must collapse to an ordered real array. Both
        // appearing correctly in one body is the proof the engine is mounted on
        // the form parse path at all — a flat parser would echo
        // `{ "user[name]": "Ada", ... }` verbatim.
        const response = await app.fetch("/expand", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "user[name]=Ada&user[age]=30&tags[]=x&tags[]=y",
        });

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            user: { name: "Ada", age: "30" },
            tags: ["x", "y"],
        });
    });

    test("GET /expand?filter[status]=active&sort[]=name&sort[]=date — query-string keys expand into a nested object and an array", async () =>
    {
        const app = await serveExpansionApp();

        // The query path is a SEPARATE surface (QueryInputs, not BodyInputs).
        // Driving a real query string proves the same expansion engine is wired
        // there too: `filter[status]` nests, the two `sort[]` entries become an
        // ordered array.
        const response = await app.fetch("/expand?filter[status]=active&sort[]=name&sort[]=date");

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            filter: { status: "active" },
            sort: ["name", "date"],
        });
    });

    test("POST /expand with a key nested deeper than the composed maxDepth(4) — rejected 400 'malformed_input' with the DEPTH message naming the configured limit", async () =>
    {
        const app = await serveExpansionApp();

        // `a[b][c][d][e]` is 5 segments deep — one past the maxDepth of 4 the
        // composed app's `config/http.ts` (committed as
        // overrides/http-tiny-bracket-limits.ts) declares. The default
        // framework limit is 16, so a rejection here can ONLY come from that
        // override value reaching the engine: this is the case that pins the
        // config → limit wire, not just "expansion has some limit".
        const response = await app.fetch("/expand", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", ...ACCEPT_JSON },
            body: "a[b][c][d][e]=x",
        });

        expect(response.status).toBe(400);

        const errorBody = (await response.json()) as { code: string; message: string };
        // 'malformed_input' (distinct from a parse failure's 'malformed_body')
        // says a structural-limit breach fired; the message is what pins WHICH
        // guard and WHICH number — only the depth guard emits "exceeding the
        // maximum of <maxDepth>", and only the override can make that 4. The
        // field-count case pins its own distinct message, so the two cases are
        // mutually exclusive rather than both green on any 400.
        expect(errorBody.code).toBe("malformed_input");
        expect(errorBody.message).toContain("exceeding the maximum of 4");
    });

    test("POST /expand with more fields than the composed maxFields(8) — rejected 400 'malformed_input' with the FIELD-COUNT message naming the configured limit", async () =>
    {
        const app = await serveExpansionApp();

        // Nine entries — one past the maxFields of 8 the composed app's
        // `config/http.ts` (committed as overrides/http-tiny-bracket-limits.ts)
        // declares. None of these keys is deep or malformed, so the ONLY guard
        // they can trip is the field-count cap; reaching it requires the
        // override's maxFields value to have flowed into the engine (the
        // default is 1000, far above 9).
        const nineFields = Array.from({ length: 9 }, (_, index) => `field${index}=${index}`).join("&");

        const response = await app.fetch("/expand", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded", ...ACCEPT_JSON },
            body: nineFields,
        });

        expect(response.status).toBe(400);

        const errorBody = (await response.json()) as { code: string; message: string };
        // The message pins the field-count branch specifically — "maximum of
        // 8 fields" is emitted by no other guard and carries no other number,
        // so this cannot pass off the depth breach (or any unrelated 400)
        // the way a bare code assertion could.
        expect(errorBody.code).toBe("malformed_input");
        expect(errorBody.message).toContain("maximum of 8 fields");
    });
});
