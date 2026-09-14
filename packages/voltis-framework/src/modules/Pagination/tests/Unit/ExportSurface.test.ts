import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, test } from "bun:test";

import * as paginationBarrel from "@voltis/modules/Pagination/main";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { LinkedOffsetPage } from "@voltis/modules/Pagination/LinkedOffsetPage";
import { LinkedPage } from "@voltis/modules/Pagination/LinkedPage";
import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import { Page } from "@voltis/modules/Pagination/Page";
import { PaginationError } from "@voltis/modules/Pagination/Errors/PaginationError";
import { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import type {
    Cursor,
    KeysetPageLinks,
    LinkedOffsetPageEnvelope,
    LinkedPageEnvelope,
    OffsetPageEnvelope,
    OffsetPageFields,
    OffsetPageLinks,
    OffsetPageMeta,
    PageEnvelope,
    PageFields,
    PageLinkOptions,
    PageMeta,
    PaginationConfigShape,
    PaginationSettingsFields,
} from "@voltis/modules/Pagination/main";

describe("voltis/pagination export surface", () => {
    test("the runtime surface is EXACTLY the deliberate public API — additions and leaks both fail here", () => {
        // Type-only exports carry no runtime key; this pins every
        // VALUE the barrel ships. A new export is a public-API
        // decision and must be made here deliberately.
        expect(Object.keys(paginationBarrel).sort()).toEqual([
            "CursorProtection",
            "LinkedOffsetPage",
            "LinkedPage",
            "OffsetPage",
            "Page",
            "PageInvariantError",
            "PaginationConfigInvalidError",
            "PaginationError",
            "PaginationOptionError",
            "PaginationSettings",
        ]);
    });

    test("the barrel re-exports the SAME classes the framework uses internally — one identity, one prototype chain", () => {
        expect(paginationBarrel.CursorProtection).toBe(CursorProtection);
        expect(paginationBarrel.PaginationError).toBe(PaginationError);
        expect(paginationBarrel.PaginationSettings).toBe(PaginationSettings);
        expect(paginationBarrel.Page).toBe(Page);
        expect(paginationBarrel.OffsetPage).toBe(OffsetPage);
        expect(paginationBarrel.LinkedPage).toBe(LinkedPage);
        expect(paginationBarrel.LinkedOffsetPage).toBe(LinkedOffsetPage);

        // A userland `catch (e) { e instanceof PaginationError }` must
        // match errors thrown by framework internals — identity, not
        // parallel copies of the class.
        expect(new paginationBarrel.PaginationConfigInvalidError("pagination.maxSize", "received 0.")).toBeInstanceOf(PaginationError);
        expect(new paginationBarrel.PaginationConfigInvalidError("pagination.maxSize", "received 0.")).toBeInstanceOf(paginationBarrel.PaginationError);
        expect(new paginationBarrel.PaginationOptionError("page", "received 0.")).toBeInstanceOf(PaginationError);
    });

    test("the as-const vocabulary ships with its exact members", () => {
        expect(paginationBarrel.CursorProtection).toEqual({ Encrypted: "encrypted", Signed: "signed", Plain: "plain" });
    });

    test("the branded cursor, the page field, envelope, link and link-option types, the config shape and the settings fields are nameable from the barrel — and stay type-only", () => {
        // Compile-time half (held by `bun run typecheck`): the type-only
        // imports above resolve from the barrel, and the annotations
        // match the surfaces they name.
        const carriedCursor: Cursor | null = null;
        const pageFields: PageFields<number> = { items: [1], size: 1, nextCursor: null, previousCursor: null };
        const offsetPageFields: OffsetPageFields<number> = { items: [1], page: 1, size: 1, hasNext: false, total: null };
        const pageEnvelope: PageEnvelope<number> = new Page(pageFields).toJSON();
        const offsetPageEnvelope: OffsetPageEnvelope<number> = new OffsetPage(offsetPageFields).toJSON();
        const pageMeta: PageMeta = pageEnvelope.meta;
        const offsetPageMeta: OffsetPageMeta = offsetPageEnvelope.meta;
        const keysetLinks: KeysetPageLinks = { next: null, previous: null };
        const offsetLinks: OffsetPageLinks = { first: "https://voltis.test/users?page=1", previous: null, next: null, last: null };
        const linkOptions: PageLinkOptions = { query: { view: "compact" }, fragment: "results", path: "/v2/users" };
        const linkedPageEnvelope: LinkedPageEnvelope<number> = new LinkedPage(pageFields, keysetLinks).toJSON();
        const linkedOffsetPageEnvelope: LinkedOffsetPageEnvelope<number> = { ...offsetPageEnvelope, links: offsetLinks };
        const shippedConfig: PaginationConfigShape = { cursor: "encrypted", defaultSize: 20, maxSize: 100 };
        const settingsFields: PaginationSettingsFields = { cursor: CursorProtection.Plain, defaultSize: 1, maxSize: 1 };

        expect(carriedCursor).toBeNull();
        expect(pageMeta.count).toBe(1);
        expect(offsetPageMeta.lastPage).toBeNull();
        expect(linkedPageEnvelope.links).toEqual(keysetLinks);
        expect(linkedOffsetPageEnvelope.links.first).toBe(offsetLinks.first);
        expect(linkOptions.path).toBe("/v2/users");
        expect(shippedConfig.maxSize).toBe(100);
        expect(new PaginationSettings(settingsFields).defaultSize).toBe(1);

        // Runtime half: a type export carries no runtime key.
        for (const typeName of [
            "Cursor",
            "PageFields",
            "OffsetPageFields",
            "PageMeta",
            "PageEnvelope",
            "OffsetPageMeta",
            "OffsetPageEnvelope",
            "LinkedPageEnvelope",
            "LinkedOffsetPageEnvelope",
            "KeysetPageLinks",
            "OffsetPageLinks",
            "PageLinkOptions",
            "PaginationConfigShape",
            "PaginationSettingsFields",
        ])
        {
            expect(typeName in paginationBarrel).toBe(false);
        }
    });

    test("internals stay internal — the validator, the field guards and the link builders never leak", () => {
        for (const internalName of ["PaginationConfigValidator", "PageFieldGuards", "PageLinkBuilder", "KeysetPageUrlBuilder", "OffsetPageUrlBuilder"])
        {
            expect(internalName in paginationBarrel).toBe(false);
        }
    });

    test("package.json maps './pagination' to the module barrel, so userland 'voltis/pagination' imports resolve", () => {
        // Drift guard over the real package definition: the barrel alone
        // is unreachable from userland unless the export entry exists.
        const packageJsonPath = fileURLToPath(new URL("../../../../../package.json", import.meta.url));
        const packageDefinition = JSON.parse(readFileSync(packageJsonPath, "utf-8")) as {
            readonly exports: Record<string, string>;
        };

        expect(packageDefinition.exports["./pagination"]).toBe("./src/modules/Pagination/main.ts");
    });
});
