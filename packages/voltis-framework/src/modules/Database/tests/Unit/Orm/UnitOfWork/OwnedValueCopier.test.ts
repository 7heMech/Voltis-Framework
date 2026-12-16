import { describe, expect, test } from "bun:test";

import { UncopyableEntityError } from "#voltis/modules/Database/Errors/UncopyableEntityError";
import { OwnedValueCopier } from "#voltis/modules/Database/Orm/UnitOfWork/OwnedValueCopier";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { OwnedObjectLookup } from "#voltis/modules/Database/Orm/Types/OwnedObjectLookup";
import type { RequestOwnership } from "#voltis/modules/Database/Orm/Types/RequestOwnership";

/**
 * The copier behind the way into an object a request owns — every value
 * assigned to one, given to `make()` or set in an entity's constructor
 * is stored as `copyIn()` hands it back — and behind `copyOf()`, which
 * hands out `copyOut()`'s copy. Its one promise is that a copy shares
 * nothing mutable with what it copied, so that no value code of another
 * request can reach is ever an owned object's own. The unit of work's
 * answers about ownership are stood in for by a lookup over a map, so
 * each case says exactly which objects a request owns and how.
 */

/** A refusal the lookup throws for an object the calling code may not use. */
class NotUsableHereError extends Error
{
    public constructor()
    {
        super("not usable here");
        this.name = "NotUsableHereError";
    }
}

/** An entity's class, as an aggregate root's would be. */
class Order
{
    public readonly reference: string = "ORD-1";
}

/** An entity's class naming itself, as a minified build needs. */
class OrderLine
{
    public static readonly displayName: string = "OrderLine";
}

/** A value object: an instance the framework treats as immutable. */
class Sku
{
    public readonly value: string;

    public constructor(value: string)
    {
        this.value = value;
    }
}

/** An array subclass, whose copy keeps its prototype. */
class TagList extends Array<string>
{
}

/** A Map subclass, whose copy keeps its prototype. */
class RoleBook extends Map<string, { since: string }>
{
}

/** A Date subclass, whose copy keeps its prototype. */
class Deadline extends Date
{
}

type LookupOverMap = {
    readonly lookup: OwnedObjectLookup;
    readonly usabilityChecks: object[];
};

/**
 * A lookup that answers from `owned` — `none` for anything absent — and
 * refuses, when the copier asks, each object in `refused`, recording
 * every object it was asked about.
 */
function lookupOver(owned: ReadonlyMap<object, RequestOwnership>, refused: ReadonlySet<object> = new Set()): LookupOverMap
{
    const usabilityChecks: object[] = [];

    return {
        usabilityChecks: usabilityChecks,
        lookup: {
            ownershipOf: function(candidate: object): RequestOwnership
            {
                return owned.get(candidate) ?? "none";
            },
            requireUsable: function(candidate: object): void
            {
                usabilityChecks.push(candidate);

                if (refused.has(candidate))
                {
                    throw new NotUsableHereError();
                }
            },
        },
    };
}

const NOTHING_OWNED = lookupOver(new Map()).lookup;

describe("copyIn(), the way into an object a request owns", () => {
    test("a plain object is copied at every depth, so nothing the caller keeps is part of the stored value", () => {
        const source = { theme: "light", layout: { columns: [1, { width: 2 }] } };
        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        expect(stored).toEqual(source);
        expect(stored).not.toBe(source);
        expect(stored.layout).not.toBe(source.layout);
        expect(stored.layout.columns).not.toBe(source.layout.columns);
        expect(stored.layout.columns[1]).not.toBe(source.layout.columns[1]);

        source.layout.columns.push(3);
        (source.layout.columns[1] as { width: number }).width = 9;

        expect(stored).toEqual({ theme: "light", layout: { columns: [1, { width: 2 }] } });
    });

    test("a primitive comes back as it is", () => {
        for (const primitive of ["text", 0, -0, Number.NaN, 12n, true, null, undefined, Symbol.for("voltis.test")])
        {
            expect(Object.is(OwnedValueCopier.copyIn(primitive, NOTHING_OWNED), primitive)).toBe(true);
        }
    });

    test("an array keeps its length, its holes, its other keys and its prototype", () => {
        const sparse = Object.assign([1, 2, 3], { note: "kept" });
        const tags = TagList.from(["a", "b"]) as TagList;

        // The hole is the case: index 1 holds nothing, not undefined.
        delete sparse[1];

        const storedSparse = OwnedValueCopier.copyIn(sparse, NOTHING_OWNED);
        const storedTags = OwnedValueCopier.copyIn(tags, NOTHING_OWNED);

        expect(storedSparse).toHaveLength(3);
        expect(1 in storedSparse).toBe(false);
        expect(storedSparse[2]).toBe(3);
        expect(storedSparse.note).toBe("kept");
        expect(storedTags).toBeInstanceOf(TagList);
        expect(storedTags).not.toBe(tags);
        expect([...storedTags]).toEqual(["a", "b"]);
    });

    test("an object with no prototype keeps none", () => {
        const source = Object.assign(Object.create(null) as object, { colour: "red" });
        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        expect(Object.getPrototypeOf(stored)).toBeNull();
        expect(stored).not.toBe(source);
        expect({ ...stored }).toEqual({ colour: "red" });
    });

    test("a key named __proto__ stays a key, and never replaces the copy's prototype", () => {
        const source = JSON.parse("{\"__proto__\": {\"polluted\": true}, \"name\": \"Ann\"}") as object;
        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        expect(Object.getPrototypeOf(stored)).toBe(Object.prototype);
        expect(Object.hasOwn(stored, "__proto__")).toBe(true);
        expect(Reflect.get(stored, "polluted")).toBeUndefined();
        expect(Reflect.get({}, "polluted")).toBeUndefined();
    });

    test("a getter is read once, and the copy holds what it returned as a plain value", () => {
        let reads = 0;
        const source = {
            get total(): number
            {
                reads += 1;

                return 42;
            },
        };
        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        expect(reads).toBe(1);
        expect(Object.getOwnPropertyDescriptor(stored, "total")).toEqual({ value: 42, writable: true, enumerable: true, configurable: true });
    });

    test("keys that are not enumerable, and symbol keys, are left out, as JSON and structured cloning leave them out", () => {
        const symbolKey = Symbol("hidden");
        const source = Object.defineProperty({ [symbolKey]: "symbol", shown: "yes" }, "unlisted", { value: "no", enumerable: false });
        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        expect(Reflect.ownKeys(stored)).toEqual(["shown"]);
    });

    test("a cycle ends, the copy referring to itself where the source did", () => {
        const source: { name: string; self?: unknown; list: unknown[] } = { name: "loop", list: [] };

        source.self = source;
        source.list.push(source);

        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        expect(stored.self).toBe(stored);
        expect(stored.list[0]).toBe(stored);
        expect(stored).not.toBe(source);
    });

    test("an object met twice is copied once, so a reference shared in the source is shared in the copy", () => {
        const shared = { city: "Leeds" };
        const stored = OwnedValueCopier.copyIn({ home: shared, work: shared }, NOTHING_OWNED);

        expect(stored.home).toBe(stored.work);
        expect(stored.home).not.toBe(shared);
    });

    test("a Uint8Array is copied, so changing the caller's array changes nothing stored", () => {
        const bytes = new Uint8Array([1, 2, 3]);
        const stored = OwnedValueCopier.copyIn(bytes, NOTHING_OWNED);

        bytes[0] = 99;

        expect([...stored]).toEqual([1, 2, 3]);
        expect(stored.buffer).not.toBe(bytes.buffer);
    });

    test("a Buffer is copied without sharing its memory, which its own slice() would share", () => {
        const buffer = Buffer.from([1, 2, 3]);
        const stored = OwnedValueCopier.copyIn(buffer, NOTHING_OWNED);
        const sharedSlice = buffer.slice();

        buffer[0] = 99;

        expect(sharedSlice[0]).toBe(99);
        expect([...stored]).toEqual([1, 2, 3]);
    });

    test("a DataView over part of a buffer is copied as that part, and an ArrayBuffer whole", () => {
        const buffer = new Uint8Array([10, 20, 30, 40]).buffer;
        const view = new DataView(buffer, 1, 2);
        const storedView = OwnedValueCopier.copyIn(view, NOTHING_OWNED);
        const storedBuffer = OwnedValueCopier.copyIn(buffer, NOTHING_OWNED);

        new Uint8Array(buffer)[1] = 99;

        expect(storedView.byteLength).toBe(2);
        expect([storedView.getUint8(0), storedView.getUint8(1)]).toEqual([20, 30]);
        expect([...new Uint8Array(storedBuffer)]).toEqual([10, 20, 30, 40]);
    });

    test("a frozen value — request input is frozen — is stored as a copy that can be edited", () => {
        const input = Object.freeze({ tags: Object.freeze(["a"]) });
        const stored = OwnedValueCopier.copyIn(input, NOTHING_OWNED);

        expect(Object.isFrozen(stored)).toBe(false);
        expect(Object.isFrozen(stored.tags)).toBe(false);
    });

    test("any other instance is kept as it is: a value object, a WeakMap", () => {
        const sku = new Sku("SKU-1");
        const cache = new WeakMap<object, number>();
        const stored = OwnedValueCopier.copyIn({ sku: sku, cache: cache }, NOTHING_OWNED);

        expect(stored.sku).toBe(sku);
        expect(stored.cache).toBe(cache);
    });

    test("a Map is copied, its values copied and its keys kept, so the copy still finds every key", () => {
        const keyObject = { id: 1 };
        const lead = { since: "2020" };
        const source = new Map<unknown, unknown>([[keyObject, lead], ["tags", ["a"]]]);
        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        lead.since = "changed";
        (source.get("tags") as string[]).push("b");
        source.set("added", 1);

        expect(stored).not.toBe(source);
        expect([...stored.keys()]).toEqual([keyObject, "tags"]);
        expect(stored.get(keyObject)).toEqual({ since: "2020" });
        expect(stored.get(keyObject)).not.toBe(lead);
        expect(stored.get("tags")).toEqual(["a"]);
    });

    test("a Set is copied with its members kept as they are, so the copy still finds every member", () => {
        const memberObject = { id: 1 };
        const source = new Set<unknown>(["ann", memberObject]);
        const stored = OwnedValueCopier.copyIn(source, NOTHING_OWNED);

        source.add("ben");

        expect(stored).not.toBe(source);
        expect([...stored]).toEqual(["ann", memberObject]);
        expect(stored.has(memberObject)).toBe(true);
    });

    test("a Map's and a Date's class is kept in the copy", () => {
        const roles = new RoleBook([["lead", { since: "2020" }]]);
        const deadline = new Deadline(Date.UTC(1999, 11, 31));
        const stored = OwnedValueCopier.copyIn({ roles: roles, deadline: deadline }, NOTHING_OWNED);

        expect(stored.roles).toBeInstanceOf(RoleBook);
        expect(stored.deadline).toBeInstanceOf(Deadline);
        expect(stored.deadline.getTime()).toBe(Date.UTC(1999, 11, 31));
    });

    test("a Date is copied, so changing the caller's date changes nothing stored, and an invalid date stays invalid", () => {
        const when = new Date(Date.UTC(1999, 11, 31));
        const stored = OwnedValueCopier.copyIn({ when: when, never: new Date(Number.NaN) }, NOTHING_OWNED);

        when.setUTCFullYear(2000);

        expect(stored.when).not.toBe(when);
        expect(stored.when.getUTCFullYear()).toBe(1999);
        expect(Number.isNaN(stored.never.getTime())).toBe(true);
    });

    test("a Map read off an owned object is copied through it, like any value read off one", () => {
        const readRoles = new Map([["lead", { since: "2020" }]]);
        const stored = OwnedValueCopier.copyIn(readRoles, lookupOver(new Map([[readRoles, "value"]])).lookup);

        expect(stored).not.toBe(readRoles);
        expect(stored.get("lead")).not.toBe(readRoles.get("lead"));
    });

    test("a row or an entity a request owns is kept as it is, once the unit of work says the calling code may use it", () => {
        const ownedRow = { id: 7 };
        const { lookup, usabilityChecks } = lookupOver(new Map([[ownedRow, "object"]]));

        expect(OwnedValueCopier.copyIn(ownedRow, lookup)).toBe(ownedRow);
        expect(usabilityChecks).toEqual([ownedRow]);
    });

    test("a row or an entity kept inside a plain value stays itself, while the value around it is copied", () => {
        const ownedLine = { sku: "SKU-1" };
        const source = { lines: [ownedLine] };
        const stored = OwnedValueCopier.copyIn(source, lookupOver(new Map([[ownedLine, "object"]])).lookup);

        expect(stored.lines).not.toBe(source.lines);
        expect(stored.lines[0]).toBe(ownedLine);
    });

    test("a row or an entity the calling code may not use is refused on its way in, by the unit of work's own refusal", () => {
        const foreignRow = { id: 8 };
        const { lookup } = lookupOver(new Map([[foreignRow, "object"]]), new Set([foreignRow]));

        FailureCapture.thrown(() => OwnedValueCopier.copyIn({ author: foreignRow }, lookup), NotUsableHereError);
    });

    test("a value read off an owned object is copied like any plain value, its own proxy checking each read", () => {
        const readDocument = { theme: "light" };
        const { lookup, usabilityChecks } = lookupOver(new Map([[readDocument, "value"]]));
        const stored = OwnedValueCopier.copyIn(readDocument, lookup);

        expect(stored).toEqual({ theme: "light" });
        expect(stored).not.toBe(readDocument);
        expect(usabilityChecks).toEqual([]);
    });
});

describe("copyOut(), the copy copyOf() hands back", () => {
    test("a row the ORM hands out is copied through, at every depth, its proxy checking each read", () => {
        const document = { theme: "light" };
        const row = { id: 1, settings: document };
        const { lookup, usabilityChecks } = lookupOver(new Map<object, RequestOwnership>([[row, "object"], [document, "value"]]));
        const copied = OwnedValueCopier.copyOut(row, lookup);

        expect(copied).toEqual({ id: 1, settings: { theme: "light" } });
        expect(copied).not.toBe(row);
        expect(copied.settings).not.toBe(document);
        expect(usabilityChecks).toEqual([]);
    });

    test("a cycle through loaded relations stays a cycle in the copy", () => {
        const post: { title: string; author?: unknown } = { title: "Hello" };
        const author = { name: "Ann", posts: [post] };

        post.author = author;

        const copied = OwnedValueCopier.copyOut(post, lookupOver(new Map<object, RequestOwnership>([[post, "object"], [author, "object"]])).lookup);
        const copiedAuthor = copied.author as { posts: unknown[] };

        expect(copiedAuthor.posts[0]).toBe(copied);
        expect(copiedAuthor).not.toBe(author);
    });

    test("an entity is refused with UncopyableEntityError, naming its class", () => {
        const order = new Order();
        const refusal = FailureCapture.thrown(() => OwnedValueCopier.copyOut(order, lookupOver(new Map([[order, "object"]])).lookup), UncopyableEntityError);

        expect(refusal.entityName).toBe("Order");
        expect(refusal.message).not.toContain("ORD-1");
    });

    test("an entity anywhere inside the value is refused, named by its displayName", () => {
        const line = new OrderLine();
        const refusal = FailureCapture.thrown(
            () => OwnedValueCopier.copyOut({ lines: [line] }, lookupOver(new Map([[line, "object"]])).lookup),
            UncopyableEntityError
        );

        expect(refusal.entityName).toBe("OrderLine");
    });

    test("an instance no request owns is kept as it is", () => {
        const sku = new Sku("SKU-1");

        expect(OwnedValueCopier.copyOut({ sku: sku }, NOTHING_OWNED).sku).toBe(sku);
    });

    test("a Map, a Set and a Date are copied on the way out as well", () => {
        const roles = new Map([["lead", { since: "2020" }]]);
        const members = new Set(["ann"]);
        const formedOn = new Date(0);
        const copied = OwnedValueCopier.copyOut({ roles: roles, members: members, formedOn: formedOn }, NOTHING_OWNED);

        expect([copied.roles === roles, copied.members === members, copied.formedOn === formedOn]).toEqual([false, false, false]);
        expect(copied.roles.get("lead")).not.toBe(roles.get("lead"));
        expect([...copied.members]).toEqual(["ann"]);
    });

    test("bytes are copied on the way out as well", () => {
        const payload = new Uint8Array([1, 2]);
        const copied = OwnedValueCopier.copyOut({ payload: payload }, NOTHING_OWNED);

        payload[0] = 99;

        expect([...copied.payload]).toEqual([1, 2]);
    });
});
