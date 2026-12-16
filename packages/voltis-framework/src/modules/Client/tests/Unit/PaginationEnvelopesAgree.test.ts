import { describe, expect, test } from "bun:test";

import type {
    KeysetPageLinks,
    LinkedOffsetPageEnvelope,
    LinkedPageEnvelope,
    OffsetPageEnvelope,
    OffsetPageLinks,
    OffsetPageMeta,
    PageEnvelope,
    PageMeta,
} from "#voltis/modules/Client/main";
import { LinkedOffsetPage } from "#voltis/modules/Pagination/LinkedOffsetPage";
import { LinkedPage } from "#voltis/modules/Pagination/LinkedPage";
import { OffsetPageUrlBuilder } from "#voltis/modules/Pagination/Links/OffsetPageUrlBuilder";
// Through the module's own entry, so the type-check fails if voltis/pagination stops exporting one.
import type {
    KeysetPageLinks as ServerKeysetPageLinks,
    LinkedOffsetPageEnvelope as ServerLinkedOffsetPageEnvelope,
    LinkedPageEnvelope as ServerLinkedPageEnvelope,
    OffsetPageEnvelope as ServerOffsetPageEnvelope,
    OffsetPageLinks as ServerOffsetPageLinks,
    OffsetPageMeta as ServerOffsetPageMeta,
    PageEnvelope as ServerPageEnvelope,
    PageMeta as ServerPageMeta,
} from "#voltis/modules/Pagination/main";
import { OffsetPage } from "#voltis/modules/Pagination/OffsetPage";
import { Page } from "#voltis/modules/Pagination/Page";
import type { Cursor } from "#voltis/modules/Pagination/Types/Cursor";
import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";

/**
 * `voltis/client` declares the shape of a page of rows for the browser,
 * under the names `voltis/pagination` gives the same shapes on the
 * server. The browser's code cannot import the server's types, so the
 * two sets are written apart, and this guard holds them to each other.
 *
 * - **By the compiler:** what the server sends must be readable as what
 *   the client declares, with the same keys at every level. A field
 *   added, removed or retyped on one side alone fails the type-check.
 * - **At run time:** each kind of page is built by the Pagination
 *   module, serialised as a response serialises it, and compared, field
 *   for field, with a value written against the client's type.
 *
 * A cursor is the one field typed differently on purpose: the server
 * brands it, and on the wire it is text.
 */

type Row = { readonly id: number; readonly title: string };

/** `true` when a value of `Sent` can be read as `Declared`. */
type Fits<Sent, Declared> = [Sent] extends [Declared] ? true : false;

/** `true` when two types have exactly the same keys, so a field on one side alone is seen. */
type SameKeys<Left, Right> = [keyof Left] extends [keyof Right] ? ([keyof Right] extends [keyof Left] ? true : false) : false;

/** `true` when each type can be read as the other. */
type Agrees<Left, Right> = Fits<Left, Right> extends true ? Fits<Right, Left> : false;

// Compiled, never run: each field accepts `true` only while the two sides agree.
export const envelopesAgree: {
    readonly keysetMetaFits: Fits<ServerPageMeta, PageMeta>;
    readonly keysetMetaKeys: SameKeys<ServerPageMeta, PageMeta>;
    readonly keysetEnvelopeFits: Fits<ServerPageEnvelope<Row>, PageEnvelope<Row>>;
    readonly keysetEnvelopeKeys: SameKeys<ServerPageEnvelope<Row>, PageEnvelope<Row>>;
    readonly linkedKeysetEnvelopeFits: Fits<ServerLinkedPageEnvelope<Row>, LinkedPageEnvelope<Row>>;
    readonly linkedKeysetEnvelopeKeys: SameKeys<ServerLinkedPageEnvelope<Row>, LinkedPageEnvelope<Row>>;
    readonly keysetLinks: Agrees<ServerKeysetPageLinks, KeysetPageLinks>;
    readonly offsetMeta: Agrees<ServerOffsetPageMeta, OffsetPageMeta>;
    readonly offsetEnvelope: Agrees<ServerOffsetPageEnvelope<Row>, OffsetPageEnvelope<Row>>;
    readonly linkedOffsetEnvelope: Agrees<ServerLinkedOffsetPageEnvelope<Row>, LinkedOffsetPageEnvelope<Row>>;
    readonly offsetLinks: Agrees<ServerOffsetPageLinks, OffsetPageLinks>;
} = {
    keysetMetaFits: true,
    keysetMetaKeys: true,
    keysetEnvelopeFits: true,
    keysetEnvelopeKeys: true,
    linkedKeysetEnvelopeFits: true,
    linkedKeysetEnvelopeKeys: true,
    keysetLinks: true,
    offsetMeta: true,
    offsetEnvelope: true,
    linkedOffsetEnvelope: true,
    offsetLinks: true,
};

const ROWS: readonly Row[] = [{ id: 3, title: "Launch" }, { id: 4, title: "Review" }];
const KEYSET_FIELDS = { items: ROWS, size: 2, nextCursor: "next-cursor" as Cursor, previousCursor: null };
const OFFSET_FIELDS = { items: ROWS, page: 2, size: 2, hasNext: true, total: 6 };

/** A page as a browser reads it: serialised as a response serialises it, then parsed. */
function asSent(page: unknown): unknown
{
    return JSON.parse(JSON.stringify(page));
}

describe("the pagination envelopes the client and the server share", () =>
{
    test("the compiler holds every envelope, its meta and its links to the server's", () =>
    {
        expect(Object.values(envelopesAgree).every((agrees) => agrees)).toBe(true);
    });

    test("a keyset page is sent as a PageEnvelope, field for field, its cursor as text", () =>
    {
        const declared: PageEnvelope<Row> = {
            data: ROWS,
            meta: { size: 2, count: 2, hasNext: true, hasPrevious: false, nextCursor: "next-cursor", previousCursor: null },
        };

        expect(asSent(new Page<Row>(KEYSET_FIELDS))).toEqual(declared);
    });

    test("a linked keyset page is sent as a LinkedPageEnvelope, with the address of each page either side", () =>
    {
        const links: KeysetPageLinks = { next: "https://app.example.com/data/events?after=next-cursor", previous: null };
        const declared: LinkedPageEnvelope<Row> = {
            data: ROWS,
            meta: { size: 2, count: 2, hasNext: true, hasPrevious: false, nextCursor: "next-cursor", previousCursor: null },
            links: links,
        };

        expect(asSent(new LinkedPage<Row>(KEYSET_FIELDS, links))).toEqual(declared);
    });

    test("a numbered page is sent as an OffsetPageEnvelope, field for field", () =>
    {
        const meta: OffsetPageMeta = { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true };
        const declared: OffsetPageEnvelope<Row> = { data: ROWS, meta: meta };

        expect(asSent(new OffsetPage<Row>(OFFSET_FIELDS))).toEqual(declared);
    });

    test("a numbered page with no count and no rows is sent with null for its total, its last page, and its first and last positions", () =>
    {
        const meta: OffsetPageMeta = { page: 1, size: 2, count: 0, total: null, lastPage: null, from: null, to: null, hasNext: false, hasPrevious: false };
        const declared: OffsetPageEnvelope<Row> = { data: [], meta: meta };

        expect(asSent(new OffsetPage<Row>({ items: [], page: 1, size: 2, hasNext: false, total: null }))).toEqual(declared);
    });

    test("a linked numbered page is sent as a LinkedOffsetPageEnvelope, with the address of the first, previous, next and last pages", () =>
    {
        const urlBuilder = new OffsetPageUrlBuilder(
            testRequest(new Request("https://app.example.com/data/events?page=2&size=2")),
            { page: "page", size: "size" },
            null
        );
        const links: OffsetPageLinks = {
            first: "https://app.example.com/data/events?size=2&page=1",
            previous: "https://app.example.com/data/events?size=2&page=1",
            next: "https://app.example.com/data/events?size=2&page=3",
            last: "https://app.example.com/data/events?size=2&page=3",
        };
        const declared: LinkedOffsetPageEnvelope<Row> = {
            data: ROWS,
            meta: { page: 2, size: 2, count: 2, total: 6, lastPage: 3, from: 3, to: 4, hasNext: true, hasPrevious: true },
            links: links,
        };

        expect(asSent(new LinkedOffsetPage<Row>(OFFSET_FIELDS, urlBuilder))).toEqual(declared);
    });
});
