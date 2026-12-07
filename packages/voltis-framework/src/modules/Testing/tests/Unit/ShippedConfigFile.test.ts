import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { ShippedConfigFile } from "@voltis/modules/Testing/Internal/Config/ShippedConfigFile";

/**
 * `ShippedConfigFile` is what the shipped-config tests list a config
 * file's settings with. A name it missed, or one it made up from a
 * comment or from a value, would let the example app's file lose a
 * setting unseen, so its reading of a source is pinned here.
 */

/** What reading a source throws, so a case can assert on the refusal's own wording. */
function refusalOf(readSettingNames: () => unknown): Error
{
    return FailureCapture.thrown(readSettingNames, Error);
}

describe("ShippedConfigFile.settingNamesDeclaredIn", () =>
{
    test("lists every setting in the order the source writes them, a block before the settings inside it", () =>
    {
        const settingNames = ShippedConfigFile.settingNamesDeclaredIn(`
            export const sessionConfig = {
                enabled: true,
                cookie: {
                    name: 'user_session',
                    lifetime: { idle: 30, absolute: 720 },
                },
                driver: 'database',
            };
        `);

        expect(settingNames).toEqual([
            "enabled",
            "cookie",
            "cookie.name",
            "cookie.lifetime",
            "cookie.lifetime.idle",
            "cookie.lifetime.absolute",
            "driver",
        ]);
    });

    test("reads no setting out of a value: an array, a call and a function are each one setting, whatever objects they hold", () =>
    {
        // Each of these values holds an object with keys of its own. None
        // is a block of settings: the framework is handed the array, the
        // call's result or the function, whole.
        const settingNames = ShippedConfigFile.settingNamesDeclaredIn(`
            export const queueConfig = {
                connections: [{ driver: 'sync' }],
                backoff: Backoff.exponential({ from: 30, upTo: 3600 }),
                resolveTenant: function(request) { return { tenant: request.host }; },
                pickQueue: (job) => ({ queue: job.name }),
            };
        `);

        expect(settingNames).toEqual(["connections", "backoff", "resolveTenant", "pickQueue"]);
    });

    test("reads a key written in quotes, as a number or by shorthand as the name it gives the setting", () =>
    {
        const settingNames = ShippedConfigFile.settingNamesDeclaredIn(`
            const pepper = 'from-elsewhere';

            export const hashingConfig = {
                'X-Request-Id': true,
                404: 'not-found',
                pepper,
            };
        `);

        expect(settingNames).toEqual(["X-Request-Id", "404", "pepper"]);
    });

    test("looks through a type annotation, `satisfies`, `as const` and brackets, around the exported object and around a block", () =>
    {
        const settingNames = ShippedConfigFile.settingNamesDeclaredIn(`
            import type { HttpConfigShape } from 'voltis/http';

            export const httpConfig: HttpConfigShape = ({
                cookies: ({ encrypt: true } as const),
                requestId: { enabled: true } satisfies object,
            } satisfies HttpConfigShape);
        `);

        expect(settingNames).toEqual(["cookies", "cookies.encrypt", "requestId", "requestId.enabled"]);
    });

    test("takes no name from a comment, a string or an object that is not the exported one", () =>
    {
        // A reader that matched `name: value` lines in the text would list
        // all three of these as settings.
        const settingNames = ShippedConfigFile.settingNamesDeclaredIn(`
            // commentedOut: true,
            const helper = { notASetting: 1 };

            export const appConfig = {
                name: 'insideAString: true',
            };
        `);

        expect(settingNames).toEqual(["name"]);
    });

    test("an exported object with no settings lists none", () =>
    {
        expect(ShippedConfigFile.settingNamesDeclaredIn("export const validationConfig = {};")).toEqual([]);
    });

    test("refuses a source that exports no object, since it would otherwise read as a file with no settings", () =>
    {
        const refusal = refusalOf(() => ShippedConfigFile.settingNamesDeclaredIn(`
            const appConfig = { name: 'Voltis' };
            export const port = 80;
        `));

        expect(refusal.message).toContain("must export exactly one object");
        expect(refusal.message).toContain("exports 0");
    });

    test("refuses a source that exports two objects, since neither can be told to be the config", () =>
    {
        const refusal = refusalOf(() => ShippedConfigFile.settingNamesDeclaredIn(`
            export const appConfig = { name: 'Voltis' };
            export const otherConfig = { port: 80 };
        `));

        expect(refusal.message).toContain("must export exactly one object");
        expect(refusal.message).toContain("exports 2");
    });

    test("refuses a spread, naming the block that holds it, since the settings it adds are not in the source", () =>
    {
        const atTheTop = refusalOf(() => ShippedConfigFile.settingNamesDeclaredIn("export const appConfig = { ...defaults, name: 'Voltis' };"));
        const inABlock = refusalOf(() => ShippedConfigFile.settingNamesDeclaredIn("export const appConfig = { cookie: { ...cookieDefaults } };"));

        expect(atTheTop.message).toContain("The exported object holds a spread");
        expect(inABlock.message).toContain("The 'cookie' block holds a spread");
    });

    test("refuses a computed key, naming the block that holds it", () =>
    {
        const refusal = refusalOf(() => ShippedConfigFile.settingNamesDeclaredIn("export const appConfig = { limits: { [limitName]: 10 } };"));

        expect(refusal.message).toContain("The 'limits' block holds a computed key");
    });
});

describe("ShippedConfigFile, over the files the repository ships", () =>
{
    test("lists the template's config files by name, sorted, and only the TypeScript ones", () =>
    {
        const fileNames = ShippedConfigFile.fileNamesShippedBy(ShippedConfigFile.TEMPLATE_PATH);

        expect(fileNames).toContain("app.ts");
        expect(fileNames).toContain("session.ts");
        expect(fileNames).toEqual([...fileNames].sort());
        expect(fileNames.filter((fileName) => fileName.endsWith(".ts") === false)).toEqual([]);
    });

    test("reads a file's own text, and lists the settings that text declares", () =>
    {
        const sessionConfig = ShippedConfigFile.shippedBy(ShippedConfigFile.TEMPLATE_PATH, "session.ts");

        expect(sessionConfig.applicationPath).toBe(ShippedConfigFile.TEMPLATE_PATH);
        expect(sessionConfig.fileName).toBe("session.ts");
        expect(sessionConfig.text).toContain("export const sessionConfig");
        expect(sessionConfig.settingNames()).toEqual(ShippedConfigFile.settingNamesDeclaredIn(sessionConfig.text));
        expect(sessionConfig.settingNames()).toContain("cookie.name");
    });

    test("names those of the expected settings a file lacks, and none it has", () =>
    {
        const sessionConfig = ShippedConfigFile.shippedBy(ShippedConfigFile.TEMPLATE_PATH, "session.ts");

        expect(sessionConfig.missingSettingNames(["cookie.name", "cookie.neverDeclared", "driver", "neverDeclared"]))
            .toEqual(["cookie.neverDeclared", "neverDeclared"]);
    });

    test("says whether an application ships a file, and refuses to read one it does not, naming the application and the file", () =>
    {
        expect(ShippedConfigFile.isShippedBy(ShippedConfigFile.TEMPLATE_PATH, "session.ts")).toBe(true);
        expect(ShippedConfigFile.isShippedBy(ShippedConfigFile.TEMPLATE_PATH, "never-shipped.ts")).toBe(false);

        const refusal = refusalOf(() => ShippedConfigFile.shippedBy(ShippedConfigFile.TEMPLATE_PATH, "never-shipped.ts"));

        expect(refusal.message).toBe("packages/create-voltis/template ships no config/never-shipped.ts.");
    });
});
