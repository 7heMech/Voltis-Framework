import { describe, expect, test } from "bun:test";
import { join as joinPath } from "node:path";

import { EntryResolver } from "@voltis/modules/Console/ServerControl/EntryResolver";

/**
 * EntryResolver is pure path maths: it decides what file `server:start`
 * spawns from the `--entry` / `--dist` pair. Entry existence is the
 * launcher's pre-flight concern, and the contradictory both-flags input
 * never reaches this class — `ServerControlCommand.resolveServerEntry`
 * fails with "Pass either --entry or --dist, not both." before
 * constructing the resolver, so the explicit-and-dist combination is
 * unreachable here and is deliberately not tested as a resolver contract.
 */

const BASE_PATH = "/srv/example-app";

describe("EntryResolver default entry", () =>
{
    test("no explicit entry and no dist preference resolves to main.ts under the base path", () =>
    {
        const resolvedEntry = new EntryResolver().resolve(BASE_PATH, null, false);

        expect(resolvedEntry.relativePath).toBe("main.ts");
        expect(resolvedEntry.absolutePath).toBe("/srv/example-app/main.ts");
    });

    test("a base path with a trailing slash still composes a normalised default absolute path", () =>
    {
        const resolvedEntry = new EntryResolver().resolve("/srv/example-app/", null, false);

        expect(resolvedEntry.relativePath).toBe("main.ts");
        expect(resolvedEntry.absolutePath).toBe(joinPath("/srv/example-app/", "main.ts"));
        expect(resolvedEntry.absolutePath).toBe("/srv/example-app/main.ts");
    });
});

describe("EntryResolver dist bundle entry", () =>
{
    test("the dist preference resolves to the canonical compiled bundle dist/main.compiled.js under the base path", () =>
    {
        const resolvedEntry = new EntryResolver().resolve(BASE_PATH, null, true);

        expect(resolvedEntry.relativePath).toBe("dist/main.compiled.js");
        expect(resolvedEntry.absolutePath).toBe("/srv/example-app/dist/main.compiled.js");
    });
});

describe("EntryResolver explicit entry", () =>
{
    test("a relative explicit entry resolves against the base path while relativePath keeps the operator's exact string", () =>
    {
        const resolvedEntry = new EntryResolver().resolve(BASE_PATH, "custom/entry.ts", false);

        expect(resolvedEntry.absolutePath).toBe("/srv/example-app/custom/entry.ts");
        expect(resolvedEntry.relativePath).toBe("custom/entry.ts");
    });

    test("an absolute explicit entry is preserved verbatim as the absolute path — resolvePath never re-anchors an absolute input", () =>
    {
        const resolvedEntry = new EntryResolver().resolve(BASE_PATH, "/opt/deployments/current/main.compiled.js", false);

        expect(resolvedEntry.absolutePath).toBe("/opt/deployments/current/main.compiled.js");
        expect(resolvedEntry.relativePath).toBe("/opt/deployments/current/main.compiled.js");
    });

    test("an explicit entry with .. segments resolves lexically above the base path — containment is the command layer's job, not this class's", () =>
    {
        // The resolver performs pure lexical resolution; it applies no
        // base-path containment. Any escape-the-base policy belongs to
        // the command layer's validation, so the resolved path is
        // simply the lexical result.
        const resolvedEntry = new EntryResolver().resolve("/srv/example-app", "../shared/entry.ts", false);

        expect(resolvedEntry.absolutePath).toBe("/srv/shared/entry.ts");
        expect(resolvedEntry.relativePath).toBe("../shared/entry.ts");
    });

    test("an empty-string explicit entry resolves to the base path itself — input validation is owned by the command layer", () =>
    {
        const resolvedEntry = new EntryResolver().resolve(BASE_PATH, "", false);

        expect(resolvedEntry.absolutePath).toBe("/srv/example-app");
        expect(resolvedEntry.relativePath).toBe("");
    });

    test("a dot explicit entry resolves to the base path while relativePath keeps the dot as written", () =>
    {
        const resolvedEntry = new EntryResolver().resolve(BASE_PATH, ".", false);

        expect(resolvedEntry.absolutePath).toBe("/srv/example-app");
        expect(resolvedEntry.relativePath).toBe(".");
    });
});
