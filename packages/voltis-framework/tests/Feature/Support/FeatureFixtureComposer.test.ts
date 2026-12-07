import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join as joinPath } from "node:path";
import { fileURLToPath } from "node:url";
import { FeatureFixtureComposer } from "./FeatureFixtureComposer";

/**
 * Pins of the feature-tier composer binding against the real committed
 * fixtures: the fixtures root it resolves names against, and the
 * copy-without-editing contract over genuine fixture files. The composer's
 * general mechanics (overrides, generated tsconfig shape, fail-loud guards,
 * cleanup) are unit-tested with the shared core in
 * `src/modules/Testing/tests/Unit/FixtureComposer.test.ts`.
 */

function committedFixtureFilePath(relativePath: string): string
{
    return fileURLToPath(new URL(`../fixtures/${relativePath}`, import.meta.url));
}

describe("FeatureFixtureComposer", () => {
    afterEach(async () => {
        await FeatureFixtureComposer.removeAll();
    });

    test("a committed base file whose comments mention @voltis/ survives composition byte-for-byte", async () => {
        const committedContents = await readFile(
            committedFixtureFilePath("minimal-app/config/encryption.ts"),
            "utf-8"
        );

        // Guard the pin itself: if minimal-app's encryption config ever stops
        // carrying the alias token outside an import specifier, this test
        // would go vacuous — fail it loudly instead so the pin moves to a
        // file that still exercises the contract.
        expect(committedContents).toContain("`@voltis/modules/Testing/Internal");

        const composedRoot = await FeatureFixtureComposer.compose("minimal-app");
        const composedContents = await readFile(joinPath(composedRoot, "config", "encryption.ts"), "utf-8");

        expect(composedContents).toBe(committedContents);
    });

    test("an inlineSource override with a real @voltis import resolves inside the composed root", async () => {
        const composedRoot = await FeatureFixtureComposer.compose("minimal-app", {
            "probe.ts": {
                inlineSource:
                    `import { Result } from "@voltis/modules/Utilities/Result/Result";\n` +
                    `export const overrideProbe = Result.ok("override-resolves");\n`,
            },
        });

        const probeModule = await import(joinPath(composedRoot, "probe.ts"));

        expect(probeModule.overrideProbe.ok).toBe(true);
        expect(probeModule.overrideProbe.unwrap()).toBe("override-resolves");
    });

    test("overridePath resolves a committed override under fixtures/<scenario>/overrides/ — the one home of that template", () => {
        const resolvedOverridePath = FeatureFixtureComposer.overridePath(
            "console-boot-logging",
            "logging-console-debug.ts"
        );

        // Compared against an independently-built path AND the real tree, so
        // the pin fails if either the template or the committed layout moves
        // — rather than silently pointing every consumer at nothing.
        expect(resolvedOverridePath).toBe(
            committedFixtureFilePath("console-boot-logging/overrides/logging-console-debug.ts")
        );
        expect(existsSync(resolvedOverridePath)).toBe(true);
    });

    test("overridesAtTheirPaths copies each committed override to the same path in the composed app, and names nothing else", () => {
        const relativePaths = ["modules/Accounts/AccountsModule.ts", "modules/Users/UsersModule.ts"];
        const overrides = FeatureFixtureComposer.overridesAtTheirPaths("auth-web-group", relativePaths);

        expect(overrides).toEqual({
            "modules/Accounts/AccountsModule.ts": { copyFrom: committedFixtureFilePath("auth-web-group/overrides/modules/Accounts/AccountsModule.ts") },
            "modules/Users/UsersModule.ts": { copyFrom: committedFixtureFilePath("auth-web-group/overrides/modules/Users/UsersModule.ts") },
        });
        expect(FeatureFixtureComposer.overridesAtTheirPaths("auth-web-group", [])).toEqual({});
    });

    test("committed fixture names resolve against tests/Feature/fixtures — a missing name fails naming that root", async () => {
        await expect(FeatureFixtureComposer.compose("no-such-feature-fixture")).rejects.toThrow(
            joinPath("tests", "Feature", "fixtures", "no-such-feature-fixture")
        );
    });
});
