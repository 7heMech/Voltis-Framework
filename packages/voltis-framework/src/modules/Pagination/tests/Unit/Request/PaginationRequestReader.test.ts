import { describe, expect, test } from "bun:test";

import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { CursorProtection } from "@voltis/modules/Pagination/Enums/CursorProtection";
import { PaginationOptionError } from "@voltis/modules/Pagination/Errors/PaginationOptionError";
import { OffsetPage } from "@voltis/modules/Pagination/OffsetPage";
import { PaginationSettings } from "@voltis/modules/Pagination/PaginationSettings";
import { PaginationRequestReader } from "@voltis/modules/Pagination/Request/PaginationRequestReader";
import type { KeysetPageRequestOptions } from "@voltis/modules/Pagination/Request/Types/KeysetPageRequestOptions";
import type { Cursor } from "@voltis/modules/Pagination/Types/Cursor";
import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { ValidationException } from "@voltis/modules/Validation/Exceptions/ValidationException";

/**
 * How a request asks for a page. Every 422 pins `ValidationException`
 * and the rule message under `errors[<parameter>]` with `toContain` —
 * rules accumulate, so one value can earn two messages — and every
 * refusal at the call pins `PaginationOptionError` naming the option.
 * The reader is built from settings with a default size of 20, a size
 * ceiling of 100 and a link-window ceiling of 100.
 */

const SETTINGS = new PaginationSettings({ cursor: CursorProtection.Plain, defaultSize: 20, maxSize: 100, maxLinkWindow: 100 });
const reader = new PaginationRequestReader(SETTINGS);

/** The page ceiling at the default size: floor(MAX_SAFE_INTEGER / 20). */
const PAGE_CEILING_AT_SIZE_20 = 450359962737049;

function requestFor(query: string = ""): HttpRequest
{
    return testRequest(new Request(`https://voltis.test/users${query}`));
}

async function captureValidationError(read: () => Promise<unknown>): Promise<ValidationException>
{
    try
    {
        await read();
    }
    catch (thrown)
    {
        if (thrown instanceof ValidationException)
        {
            return thrown;
        }

        throw new Error(`expected a ValidationException, received ${String(thrown)}`);
    }

    throw new Error("expected the request to be refused, but it was read");
}

async function captureOptionError(read: () => Promise<unknown>): Promise<PaginationOptionError>
{
    try
    {
        await read();
    }
    catch (thrown)
    {
        if (thrown instanceof PaginationOptionError)
        {
            return thrown;
        }

        throw new Error(`expected a PaginationOptionError, received ${String(thrown)}`);
    }

    throw new Error("expected the option to be refused, but it was accepted");
}

/** Values outside a positive-safe-integer domain, as a call-site option. */
const NOT_A_SIZE_OPTION: readonly [label: string, value: unknown][] = [
    ["zero", 0],
    ["a negative number", -1],
    ["a fraction", 1.5],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a numeric string", "10"],
    ["null", null],
];

describe("PaginationRequestReader", () => {
    describe("readKeyset — the size parameter", () => {
        test("no size in the query → the settings default, and no cursors", async () => {
            const pageRequest = await reader.readKeyset(requestFor());

            expect(pageRequest.size).toBe(20);
            expect(pageRequest.after).toBeNull();
            expect(pageRequest.before).toBeNull();
            expect(pageRequest.parameters).toEqual({ size: "size", after: "after", before: "before" });
        });

        test.each([
            ["?size=1", 1],
            ["?size=2", 2],
            ["?size=100", 100],
        ])("%s is read as %d — the ceiling is inclusive", async (query, size) => {
            expect((await reader.readKeyset(requestFor(query))).size).toBe(size);
        });

        test.each(["?size=0", "?size=101", "?size=-0", "?size=4503599627370495"])(
            "%s → 422 on size: Must be between 1 and 100.",
            async (query) => {
                const failure = await captureValidationError(() => reader.readKeyset(requestFor(query)));

                expect(failure.errors["size"]).toContain("Must be between 1 and 100.");
            }
        );

        test("?size=1.5 → 422 on size: Must be an integer.", async () => {
            const failure = await captureValidationError(() => reader.readKeyset(requestFor("?size=1.5")));

            expect(failure.errors["size"]).toContain("Must be an integer.");
        });

        test("?size=Infinity → both the integer and the between messages — rules accumulate", async () => {
            const failure = await captureValidationError(() => reader.readKeyset(requestFor("?size=Infinity")));

            expect(failure.errors["size"]).toContain("Must be an integer.");
            expect(failure.errors["size"]).toContain("Must be between 1 and 100.");
        });

        test("?size=1e21 → both the safe-range and the between messages — an integer past the safe range is refused as an integer too", async () => {
            const failure = await captureValidationError(() => reader.readKeyset(requestFor("?size=1e21")));

            expect(failure.errors["size"]).toEqual([
                "Must be an integer between -9007199254740991 and 9007199254740991.",
                "Must be between 1 and 100.",
            ]);
        });

        test.each(["?size=abc", "?size=NaN", "?size=%20", "?size=%EF%BC%91%EF%BC%92"])(
            "%s → 422 on size: The size field must be a number.",
            async (query) => {
                const failure = await captureValidationError(() => reader.readKeyset(requestFor(query)));

                expect(failure.errors["size"]).toContain("The size field must be a number.");
            }
        );

        test("?size= → the default: empty means absent, and the validator is never consulted", async () => {
            expect((await reader.readKeyset(requestFor("?size="))).size).toBe(20);
        });

        test.each([
            ["?size=0x10", 16],
            ["?size=1e1", 10],
            ["?size=+5", 5],
            ["?size=%205%20", 5],
        ])("%s is read as %d — the coercion is request.query.as's, and the reader adds no second parser", async (query, size) => {
            expect((await reader.readKeyset(requestFor(query))).size).toBe(size);
        });

        test("?size=2&size=999 → the first value", async () => {
            expect((await reader.readKeyset(requestFor("?size=2&size=999"))).size).toBe(2);
        });

        test("?size[]=2 → the default: a bracketed key is not the size parameter", async () => {
            expect((await reader.readKeyset(requestFor("?size[]=2"))).size).toBe(20);
        });
    });

    describe("readKeyset — the per-call defaultSize and maxSize", () => {
        test("{ defaultSize: 5 } is the size when the request names none, and ?size=3 beats it — a default, never a fixed page size", async () => {
            expect((await reader.readKeyset(requestFor(), { defaultSize: 5 })).size).toBe(5);
            expect((await reader.readKeyset(requestFor("?size=3"), { defaultSize: 5 })).size).toBe(3);
        });

        test("{ defaultSize: 5, maxSize: 10 }: ?size=10 is read and ?size=11 → 422 Must be between 1 and 10.", async () => {
            expect((await reader.readKeyset(requestFor("?size=10"), { defaultSize: 5, maxSize: 10 })).size).toBe(10);

            const failure = await captureValidationError(() => reader.readKeyset(requestFor("?size=11"), { defaultSize: 5, maxSize: 10 }));

            expect(failure.errors["size"]).toContain("Must be between 1 and 10.");
        });

        test("{ maxSize: 10 } alone, under a configured default of 20, is refused naming maxSize — the default would exceed it", async () => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor(), { maxSize: 10 }));

            expect(failure.optionName).toBe("maxSize");
            expect(failure.message).toBe(
                "Pagination option 'maxSize' is invalid: received 10, which is below the configured default size 20 — pass a defaultSize of at most 10 as well."
            );
        });

        test("{ defaultSize: 200 } is refused naming defaultSize — it exceeds the configured maxSize of 100", async () => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor(), { defaultSize: 200 }));

            expect(failure.optionName).toBe("defaultSize");
            expect(failure.message).toBe("Pagination option 'defaultSize' is invalid: must not exceed maxSize — received 200 with maxSize 100.");
        });

        test("{ defaultSize: 50, maxSize: 20 } is refused naming defaultSize, quoting both", async () => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor(), { defaultSize: 50, maxSize: 20 }));

            expect(failure.optionName).toBe("defaultSize");
            expect(failure.message).toContain("received 50 with maxSize 20.");
        });

        test("{ defaultSize: 100 } equal to maxSize is legal", async () => {
            expect((await reader.readKeyset(requestFor(), { defaultSize: 100 })).size).toBe(100);
        });

        test("a size key on the request form is not an option — it is ignored, and the configured default applies", async () => {
            // `size` is the options form's fixed page size; on the request
            // form the per-call value is `defaultSize`, and the type
            // refuses `size` outright. At runtime an unknown key is
            // simply not read, so a caller who forces one past the types
            // gets the setting, never a silently fixed page.
            expect((await reader.readKeyset(requestFor(), { size: 5 } as never)).size).toBe(20);
        });

        test.each(NOT_A_SIZE_OPTION)("%s as defaultSize is refused naming defaultSize", async (_, defaultSize) => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor(), { defaultSize: defaultSize as never }));

            expect(failure.optionName).toBe("defaultSize");
            expect(failure.message).toContain("takes a positive whole number — received");
        });

        test.each(NOT_A_SIZE_OPTION)("%s as maxSize is refused naming maxSize", async (_, maxSize) => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor(), { maxSize: maxSize as never }));

            expect(failure.optionName).toBe("maxSize");
            expect(failure.message).toContain("takes a positive whole number — received");
        });

        test("the options are judged before the request — { defaultSize: 0 } with ?size=abc is the option refusal, never a 422", async () => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor("?size=abc"), { defaultSize: 0 }));

            expect(failure.optionName).toBe("defaultSize");
        });

        test("the link options are judged before the request — { links: { path: '' } } with ?size=abc is the option refusal", async () => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor("?size=abc"), { links: { path: "" } }));

            expect(failure.optionName).toBe("links.path");
        });
    });

    describe("readKeyset — the cursors", () => {
        test("?after=T is carried as the after cursor, verbatim, with no before", async () => {
            const pageRequest = await reader.readKeyset(requestFor("?after=T"));

            expect(pageRequest.after).toBe("T" as Cursor);
            expect(pageRequest.before).toBeNull();
        });

        test("?before=T is carried as the before cursor, with no after", async () => {
            const pageRequest = await reader.readKeyset(requestFor("?before=T"));

            expect(pageRequest.before).toBe("T" as Cursor);
            expect(pageRequest.after).toBeNull();
        });

        test("?after= is an absent cursor; ?after=%20 is a present one — empty means absent, a space does not", async () => {
            expect((await reader.readKeyset(requestFor("?after="))).after).toBeNull();
            expect((await reader.readKeyset(requestFor("?after=%20"))).after).toBe(" " as Cursor);
        });

        test("?after=A&before=B → 422 keyed on before: a page is walked in one direction", async () => {
            const failure = await captureValidationError(() => reader.readKeyset(requestFor("?after=A&before=B")));

            expect(Object.keys(failure.errors)).toEqual(["before"]);
            expect(failure.errors["before"]).toContain(
                "The before field cannot be combined with the after field: a page is walked in one direction."
            );
        });

        test("a 20 000-character cursor is carried verbatim — validity is the codec's business", async () => {
            const token = "c".repeat(20_000);
            const pageRequest = await reader.readKeyset(requestFor(`?after=${token}`));

            expect(pageRequest.after).toBe(token as Cursor);
            expect(pageRequest.after?.length).toBe(20_000);
        });

        test("a percent-encoded emoji decodes to the emoji — two UTF-16 code units", async () => {
            const pageRequest = await reader.readKeyset(requestFor("?after=%F0%9F%99%82"));

            expect(pageRequest.after).toBe("\u{1F642}" as Cursor);
            expect(pageRequest.after?.length).toBe(2);
        });

        test.each(["null", "undefined", "__proto__"])("?after=%s is the literal string, never a keyword or a prototype key", async (token) => {
            expect((await reader.readKeyset(requestFor(`?after=${token}`))).after).toBe(token as Cursor);
        });

        test("?after=a&after=b → the first value", async () => {
            expect((await reader.readKeyset(requestFor("?after=a&after=b"))).after).toBe("a" as Cursor);
        });
    });

    describe("readKeyset — renamed parameters", () => {
        const RENAMED: KeysetPageRequestOptions = { parameters: { size: "pageSize", after: "cursor", before: "backCursor" } };

        test("the given names are read and the default names are ignored", async () => {
            const pageRequest = await reader.readKeyset(requestFor("?pageSize=3&cursor=T&size=9&after=X"), RENAMED);

            expect(pageRequest.size).toBe(3);
            expect(pageRequest.after).toBe("T" as Cursor);
            expect(pageRequest.before).toBeNull();
            expect(pageRequest.parameters).toEqual({ size: "pageSize", after: "cursor", before: "backCursor" });
        });

        test("a partial rename keeps the defaults for the rest", async () => {
            const pageRequest = await reader.readKeyset(requestFor("?size=4&cursor=T"), { parameters: { after: "cursor" } });

            expect(pageRequest.size).toBe(4);
            expect(pageRequest.after).toBe("T" as Cursor);
            expect(pageRequest.parameters).toEqual({ size: "size", after: "cursor", before: "before" });
        });

        test("a camelCase name is humanised in the rule message", async () => {
            const failure = await captureValidationError(() => reader.readKeyset(requestFor("?pageSize=abc"), RENAMED));

            expect(failure.errors["pageSize"]).toContain("The page size field must be a number.");
        });

        test("the both-cursors refusal is keyed and worded by the resolved names", async () => {
            const failure = await captureValidationError(() => reader.readKeyset(requestFor("?cursor=A&backCursor=B"), RENAMED));

            expect(failure.errors["backCursor"]).toContain(
                "The back cursor field cannot be combined with the cursor field: a page is walked in one direction."
            );
        });

        test.each([
            ["a duplicate of another rename", { after: "c", before: "c" }, "parameters.before", "received 'c', which is also the after parameter — every name must be distinct."],
            ["a rename onto another parameter's default", { size: "after" }, "parameters.size", "received 'after', which is also the after parameter — every name must be distinct."],
            ["an empty string", { after: "" }, "parameters.after", "takes a non-empty parameter name — received ''."],
            ["a non-string", { size: 5 }, "parameters.size", "takes a non-empty parameter name — received 5."],
            ["null", { before: null }, "parameters.before", "takes a non-empty parameter name — received null."],
            ["__proto__", { after: "__proto__" }, "parameters.after", "received '__proto__' — a prototype key cannot name a parameter."],
            ["constructor", { before: "constructor" }, "parameters.before", "received 'constructor' — a prototype key cannot name a parameter."],
            ["prototype", { size: "prototype" }, "parameters.size", "received 'prototype' — a prototype key cannot name a parameter."],
        ])("%s as a parameter name is refused naming the option", async (_, parameters, optionName, problem) => {
            const failure = await captureOptionError(() => reader.readKeyset(requestFor(), { parameters: parameters as never }));

            expect(failure.optionName).toBe(optionName);
            expect(failure.message).toBe(`Pagination option '${optionName}' is invalid: ${problem}`);
        });
    });

    describe("readOffset", () => {
        test("no query → page 1, the default size, and no total", async () => {
            const pageRequest = await reader.readOffset(requestFor());

            expect(pageRequest.page).toBe(1);
            expect(pageRequest.size).toBe(20);
            expect(pageRequest.withTotal).toBe(false);
            expect(pageRequest.parameters).toEqual({ page: "page", size: "size" });
        });

        test("?page=3&size=10 → page 3 at size 10", async () => {
            const pageRequest = await reader.readOffset(requestFor("?page=3&size=10"));

            expect(pageRequest.page).toBe(3);
            expect(pageRequest.size).toBe(10);
        });

        test("withTotal is carried as given — true, false, or false when omitted", async () => {
            expect((await reader.readOffset(requestFor(), { withTotal: true })).withTotal).toBe(true);
            expect((await reader.readOffset(requestFor(), { withTotal: false })).withTotal).toBe(false);
            expect((await reader.readOffset(requestFor(), {})).withTotal).toBe(false);
        });

        test("a withTotal that is not a boolean is refused naming withTotal — never read as truthy", async () => {
            const failure = await captureOptionError(() => reader.readOffset(requestFor(), { withTotal: "yes" as never }));

            expect(failure.optionName).toBe("withTotal");
            expect(failure.message).toBe("Pagination option 'withTotal' is invalid: takes true or false — received 'yes'.");
        });

        test.each(["?page=0", "?page=-1", "?page=-0"])(
            "%s → 422 on page: Must be between 1 and the ceiling at the default size",
            async (query) => {
                const failure = await captureValidationError(() => reader.readOffset(requestFor(query)));

                expect(failure.errors["page"]).toContain(`Must be between 1 and ${PAGE_CEILING_AT_SIZE_20}.`);
            }
        );

        test("?page=1.5 → 422 on page: Must be an integer.", async () => {
            const failure = await captureValidationError(() => reader.readOffset(requestFor("?page=1.5")));

            expect(failure.errors["page"]).toContain("Must be an integer.");
        });

        test("?page=1e21 → both the safe-range and the between messages — an integer past the safe range is refused as an integer too", async () => {
            const failure = await captureValidationError(() => reader.readOffset(requestFor("?page=1e21")));

            expect(failure.errors["page"]).toEqual([
                "Must be an integer between -9007199254740991 and 9007199254740991.",
                `Must be between 1 and ${PAGE_CEILING_AT_SIZE_20}.`,
            ]);
        });

        test.each(["?page=abc", "?page=NaN", "?page=%20"])("%s → 422 on page: The page field must be a number.", async (query) => {
            const failure = await captureValidationError(() => reader.readOffset(requestFor(query)));

            expect(failure.errors["page"]).toContain("The page field must be a number.");
        });

        test("?page= → page 1: empty means absent", async () => {
            expect((await reader.readOffset(requestFor("?page="))).page).toBe(1);
        });

        test("the page ceiling follows the size — floor(MAX_SAFE_INTEGER / size) — so page × size is always a safe integer", async () => {
            const accepted = await reader.readOffset(requestFor("?size=2&page=4503599627370495"));

            expect(accepted.page).toBe(4503599627370495);
            expect(Number.isSafeInteger(accepted.page * accepted.size)).toBe(true);

            const failure = await captureValidationError(() => reader.readOffset(requestFor("?size=2&page=4503599627370496")));

            expect(failure.errors["page"]).toContain("Must be between 1 and 4503599627370495.");
        });

        test("the size is judged before the page — ?size=abc&page=0 is a size failure alone", async () => {
            const failure = await captureValidationError(() => reader.readOffset(requestFor("?size=abc&page=0")));

            expect(Object.keys(failure.errors)).toEqual(["size"]);
        });

        test("{ defaultSize: 5, maxSize: 10 } bounds the offset form exactly as the keyset form — 5 by default, ?size=10 accepted, ?size=11 a 422 naming the ceiling", async () => {
            expect((await reader.readOffset(requestFor(), { defaultSize: 5, maxSize: 10 })).size).toBe(5);
            expect((await reader.readOffset(requestFor("?size=10"), { defaultSize: 5, maxSize: 10 })).size).toBe(10);

            const failure = await captureValidationError(() => reader.readOffset(requestFor("?size=11"), { defaultSize: 5, maxSize: 10 }));

            expect(failure.errors["size"]).toContain("Must be between 1 and 10.");
        });

        test("{ defaultSize: 200 } on the offset form is refused at the call naming defaultSize — the same option contract as the keyset form", async () => {
            const failure = await captureOptionError(() => reader.readOffset(requestFor(), { defaultSize: 200 }));

            expect(failure.optionName).toBe("defaultSize");
            expect(failure.message).toBe("Pagination option 'defaultSize' is invalid: must not exceed maxSize — received 200 with maxSize 100.");
        });

        test("the links option reaches every link of a numbered page — query beneath the page parameter, path with the fragment", async () => {
            const pageRequest = await reader.readOffset(requestFor("?page=2"), {
                links: { query: { view: "compact" }, fragment: "results", path: "/v2/users" },
            });
            const linked = pageRequest.withLinks(new OffsetPage({ items: [], page: 2, size: 20, hasNext: true, total: 60 }));

            expect(linked.links.first).toBe("https://voltis.test/v2/users?view=compact&page=1#results");
            expect(linked.links.next).toBe("https://voltis.test/v2/users?view=compact&page=3#results");
            expect(linked.url(9)).toBe("https://voltis.test/v2/users?view=compact&page=9#results");
        });

        test("a bad links option on the offset form is refused at the call, before the request is read", async () => {
            const failure = await captureOptionError(() => reader.readOffset(requestFor("?page=abc"), { links: { path: "//evil.example/x" } }));

            expect(failure.optionName).toBe("links.path");
        });

        test("renamed page and size parameters are read by their names", async () => {
            const pageRequest = await reader.readOffset(requestFor("?p=2&s=5&page=9&size=9"), { parameters: { page: "p", size: "s" } });

            expect(pageRequest.page).toBe(2);
            expect(pageRequest.size).toBe(5);
            expect(pageRequest.parameters).toEqual({ page: "p", size: "s" });
        });

        test("{ parameters: { page: 'size' } } is refused — it collides with the size parameter", async () => {
            const failure = await captureOptionError(() => reader.readOffset(requestFor(), { parameters: { page: "size" } }));

            expect(failure.optionName).toBe("parameters.page");
            expect(failure.message).toContain("received 'size', which is also the size parameter");
        });
    });

    describe("readOffset — the per-call maxLinkWindow", () => {
        /** A page with four hundred pages behind it, so a window is only ever bounded by the ceiling under test. */
        function linkedPageFrom(pageRequest: Awaited<ReturnType<typeof reader.readOffset>>)
        {
            return pageRequest.withLinks(new OffsetPage({ items: [], page: 1, size: 20, hasNext: true, total: 8_000 }));
        }

        test("omitted → the settings' ceiling: a window of 100 pages is built and one of 101 is refused naming end", async () => {
            const page = linkedPageFrom(await reader.readOffset(requestFor()));

            expect(page.urlRange(1, 100)).toHaveLength(100);

            const failure = await captureOptionError(async () => page.urlRange(1, 101));

            expect(failure.optionName).toBe("end");
            expect(failure.message).toBe(
                "Pagination option 'end' is invalid: a window from 1 to 101 spans 101 pages, past the 100 that maxLinkWindow allows — " +
                "narrow the window, or pass maxLinkWindow: null at the call to lift the ceiling for this page."
            );
        });

        test("{ maxLinkWindow: 3 } bounds this page's windows to three pages — the setting is not consulted", async () => {
            const page = linkedPageFrom(await reader.readOffset(requestFor(), { maxLinkWindow: 3 }));

            expect(page.urlRange(5, 7).map((pageUrl) => pageUrl.page)).toEqual([5, 6, 7]);

            const failure = await captureOptionError(async () => page.urlRange(5, 8));

            expect(failure.message).toContain("a window from 5 to 8 spans 4 pages, past the 3 that maxLinkWindow allows");
        });

        test("{ maxLinkWindow: null } lifts the ceiling for this page — a window wider than the setting is built", async () => {
            const page = linkedPageFrom(await reader.readOffset(requestFor(), { maxLinkWindow: null }));

            expect(page.urlRange(1, 400)).toHaveLength(400);
        });

        test("a per-call ceiling above the setting is honoured too — the setting is a default, not a floor", async () => {
            const page = linkedPageFrom(await reader.readOffset(requestFor(), { maxLinkWindow: 250 }));

            expect(page.urlRange(1, 250)).toHaveLength(250);
        });

        test.each([
            ["zero", 0],
            ["a negative number", -1],
            ["a fraction", 1.5],
            ["NaN", Number.NaN],
            ["Infinity", Number.POSITIVE_INFINITY],
            ["an integer past the safe range", 2 ** 53],
            ["a numeric string", "10"],
            ["a boolean", true],
        ] as const)("{ maxLinkWindow: %s } is refused at the call naming maxLinkWindow — only a positive whole number or null is an answer", async (_, value) => {
            const failure = await captureOptionError(() => reader.readOffset(requestFor(), { maxLinkWindow: value as never }));

            expect(failure.optionName).toBe("maxLinkWindow");
            expect(failure.message).toContain("Pagination option 'maxLinkWindow' is invalid: takes a positive whole number, or null to lift the ceiling — received");
        });

        test("the option is judged before the request is read — a bad maxLinkWindow beside ?page=abc is the option error, not the 422", async () => {
            const failure = await captureOptionError(() => reader.readOffset(requestFor("?page=abc"), { maxLinkWindow: 0 }));

            expect(failure.optionName).toBe("maxLinkWindow");
        });

        test("the ceiling never touches url(n) or the four links — a page deep in a large set links as it always did", async () => {
            const pageRequest = await reader.readOffset(requestFor("?page=300"), { maxLinkWindow: 1 });
            const page = pageRequest.withLinks(new OffsetPage({ items: [], page: 300, size: 20, hasNext: true, total: 8_000 }));

            expect(page.links.last).toBe("https://voltis.test/users?page=400");
            expect(page.url(399)).toBe("https://voltis.test/users?page=399");
            expect(page.urlRange(300, 300)).toHaveLength(1);
        });
    });

    describe("isHttpRequest(candidate) — a structural guard, never instanceof", () => {
        test("true for a request", () => {
            expect(PaginationRequestReader.isHttpRequest(requestFor())).toBe(true);
        });

        test.each([
            ["an options bag", { defaultSize: 5 }],
            ["an object whose url and query are strings", { url: "https://voltis.test/users", query: "size=2" }],
            ["null", null],
            ["undefined", undefined],
            ["a string", "https://voltis.test/users"],
            ["an object whose url lacks fullWithQuery", { url: {}, query: { as: () => undefined } }],
            ["an object whose query lacks as", { url: { fullWithQuery: () => "" }, query: {} }],
        ])("false for %s", (_, candidate) => {
            expect(PaginationRequestReader.isHttpRequest(candidate)).toBe(false);
        });

        test("narrows the type — the request's URL is usable after the guard", () => {
            const candidate: unknown = requestFor("?a=1");

            if (PaginationRequestReader.isHttpRequest(candidate) === false)
            {
                throw new Error("expected the request to be recognised");
            }

            expect(candidate.url.fullWithQuery({})).toBe("https://voltis.test/users?a=1");
        });
    });
});
