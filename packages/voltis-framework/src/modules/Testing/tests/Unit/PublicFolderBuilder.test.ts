import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, lstatSync, readdirSync, readFileSync, statSync } from "node:fs";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { PublicFolderBuilder } from "#voltis/modules/Testing/Internal/FileSystem/PublicFolderBuilder";

/**
 * The public file suites walk what this builder writes. A link written
 * as a copy, or a folder left readable, would let a case pass that the
 * index never had to refuse anything in, so each kind of entry is read
 * back from disk as it is.
 */
describe("PublicFolderBuilder", () =>
{
    afterEach(() =>
    {
        PublicFolderBuilder.removeAll();
    });

    test("a file is written under public/, with its folders, and the modification time given", () =>
    {
        const modifiedAt = Instant.fromEpochMilliseconds(1_700_000_000_000);
        const builder = PublicFolderBuilder.create().file("img/logo.png", "png", { modifiedAt: modifiedAt });

        expect(readFileSync(builder.pathOf("img/logo.png"), "utf-8")).toBe("png");
        expect(statSync(builder.pathOf("img/logo.png")).mtimeMs).toBe(1_700_000_000_000);
    });

    test("links are symbolic links to the target given, and a broken link points at nothing", () =>
    {
        const builder = PublicFolderBuilder.create();
        const secret = builder.outsideFile("secret.txt");
        const secrets = builder.outsideFolder("secrets");

        builder.linkToFile("leak.txt", secret).linkToFolder("leaks", secrets).brokenLink("gone.txt");

        expect(lstatSync(builder.pathOf("leak.txt")).isSymbolicLink()).toBe(true);
        expect(readFileSync(builder.pathOf("leak.txt"), "utf-8")).toBe("outside the public folder");
        expect(lstatSync(builder.pathOf("leaks")).isSymbolicLink()).toBe(true);
        expect(readdirSync(builder.pathOf("leaks"))).toEqual(["secret.txt"]);
        expect(lstatSync(builder.pathOf("gone.txt")).isSymbolicLink()).toBe(true);
        expect(existsSync(builder.pathOf("gone.txt"))).toBe(false);
    });

    test("files outside public/ sit beside it, in the application's root", () =>
    {
        const builder = PublicFolderBuilder.create();

        expect(builder.outsideFile("config/app.ts").startsWith(`${builder.applicationRoot}/config/`)).toBe(true);
        expect(builder.publicFolder).toBe(`${builder.applicationRoot}/public`);
    });

    test.skipIf(PublicFolderBuilder.canMakeFoldersUnreadable() === false)(
        "an unreadable folder refuses to be read, and removeAll() still removes it",
        () =>
        {
            const builder = PublicFolderBuilder.create().unreadableFolder("locked");

            expect(() => readdirSync(builder.pathOf("locked"))).toThrow();

            PublicFolderBuilder.removeAll();

            expect(existsSync(builder.applicationRoot)).toBe(false);
        }
    );

    test("removeAll() removes every root made", () =>
    {
        const first = PublicFolderBuilder.create().file("a.txt");
        const second = PublicFolderBuilder.create().folder(".well-known");

        PublicFolderBuilder.removeAll();

        expect(existsSync(first.applicationRoot)).toBe(false);
        expect(existsSync(second.applicationRoot)).toBe(false);
    });
});
