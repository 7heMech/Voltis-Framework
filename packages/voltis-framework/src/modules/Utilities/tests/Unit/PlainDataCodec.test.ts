import { describe, expect, test } from "bun:test";

import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { PlainDataError } from "@voltis/modules/Utilities/PlainDataCodec/Errors/PlainDataError";
import { PlainDataCodec } from "@voltis/modules/Utilities/PlainDataCodec/PlainDataCodec";
import type { PlainDataClaim } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataClaim";
import type { PlainDataExtension } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataExtension";
import type { PlainDataRefusalReason } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRefusalReason";
import type { PlainDataRestoration } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataRestoration";
import * as utilitiesBarrel from "@voltis/modules/Utilities/main";
import type { PlainDataCodecOptions, PlainDataValue } from "@voltis/modules/Utilities/main";

/**
 * `PlainDataCodec` is the boundary data crosses into a JSON store and
 * back, shared by a job's payload, a queued event and a session's values.
 * Each of those carriers pins the walk's rules in its own words: Job's
 * through `Job/tests/Unit/Payload/JobPayloadCodec.test.ts`, every refusal
 * reason and every database hazard included, and the session's through
 * its value codec. This file pins what belongs to the codec alone: its
 * options, its error, and the contract an extension is held to.
 */

/** A value object of a module's own, which an extension carries as tagged text. */
class Money
{
    public constructor(public readonly pence: number) {}
}

/** An object a module's extension refuses outright, and that nothing else may read. */
class SecretHandle
{
    public get reading(): never
    {
        throw new Error("the walk read an object an extension had refused");
    }
}

/** Carries `Money` as `money` tagged text, and refuses `SecretHandle`. */
class MoneyExtension implements PlainDataExtension
{
    public readonly claimedValues: object[] = [];

    public claim(value: object): PlainDataClaim
    {
        this.claimedValues.push(value);

        if (value instanceof SecretHandle)
        {
            return { outcome: "refused", reason: "secret-handle", description: "it is a secret handle, which never leaves the process." };
        }

        return value instanceof Money ? { outcome: "tagged", tag: "money", text: String(value.pence) } : { outcome: "unclaimed" };
    }

    public restore(tag: string, text: string): PlainDataRestoration
    {
        if (tag !== "money")
        {
            return { outcome: "unknown-tag" };
        }

        if (/^-?[0-9]+$/u.test(text) === false)
        {
            throw new Error(`not a whole number of pence: ${text}`);
        }

        return { outcome: "restored", value: new Money(Number(text)) };
    }
}

/** An extension that claims nothing and knows no tag, so the walk carries on past it. */
class SilentExtension implements PlainDataExtension
{
    public claim(_value: object): PlainDataClaim
    {
        return { outcome: "unclaimed" };
    }

    public restore(_tag: string, _text: string): PlainDataRestoration
    {
        return { outcome: "unknown-tag" };
    }
}

function refusalOf(work: () => unknown): PlainDataError
{
    return FailureCapture.thrown(work, PlainDataError);
}

describe("PlainDataCodec — options", () =>
{
    test("a refusal's path starts with `value` when the call names no root", () =>
    {
        const refusal = refusalOf(() => PlainDataCodec.encode({ total: Number.NaN }));

        expect(PlainDataCodec.DEFAULT_ROOT_PATH).toBe("value");
        expect(refusal.path).toBe("value.total");
        expect(refusal.message).toBe("value.total is not plain data: it is NaN or an infinity, which JSON cannot hold.");
    });

    test("rootPath names the start of every path, on the way in and on the way back", () =>
    {
        expect(refusalOf(() => PlainDataCodec.encode([undefined], { rootPath: "cart.items" })).path).toBe("cart.items[0]");
        expect(refusalOf(() => PlainDataCodec.decode({ $voltis: "unknown", value: "x" }, { rootPath: "cart.items" })).path).toBe("cart.items");
    });

    test("with no extensions given, a class instance is refused and a tagged value cannot be read back", () =>
    {
        expect(refusalOf(() => PlainDataCodec.encode(new Money(5))).reason).toBe("class-instance");
        expect(refusalOf(() => PlainDataCodec.decode({ $voltis: "money", value: "5" })).reason).toBe("unknown-tag");
    });
});

describe("PlainDataCodec — the extension contract", () =>
{
    test("a value an extension tags travels as an object holding its tag and its text, and is rebuilt on the way back", () =>
    {
        const extensions = [new MoneyExtension()];
        const encoded = PlainDataCodec.encode({ price: new Money(1299) }, { extensions: extensions });
        const decoded = PlainDataCodec.decode(JSON.parse(JSON.stringify(encoded)), { extensions: extensions }) as { readonly price: Money };

        expect(encoded).toEqual({ price: { $voltis: "money", value: "1299" } });
        expect(decoded.price).toBeInstanceOf(Money);
        expect(decoded.price.pence).toBe(1299);
    });

    test("an extension's refusal names its own reason and description, with the walk's path, and the object is never read", () =>
    {
        const refusal = refusalOf(() => PlainDataCodec.encode({ vault: [new SecretHandle()] }, { extensions: [new MoneyExtension()] }));

        expect(refusal.reason).toBe("extension");
        expect(refusal.extensionReason).toBe("secret-handle");
        expect(refusal.description).toBe("it is a secret handle, which never leaves the process.");
        expect(refusal.path).toBe("value.vault[0]");
        expect(refusal.message).toBe("value.vault[0] is not plain data: it is a secret handle, which never leaves the process.");
    });

    test("extensions are asked before the codec's own rules: one may carry a Map the codec would refuse", () =>
    {
        const mapCarrier: PlainDataExtension = {
            claim: function(value: object): PlainDataClaim
            {
                return value instanceof Map ? { outcome: "tagged", tag: "map", text: JSON.stringify([...value]) } : { outcome: "unclaimed" };
            },
            restore: function(tag: string, text: string): PlainDataRestoration
            {
                return tag === "map" ? { outcome: "restored", value: new Map(JSON.parse(text) as [string, number][]) } : { outcome: "unknown-tag" };
            },
        };

        expect(refusalOf(() => PlainDataCodec.encode(new Map([["a", 1]]))).reason).toBe("collection");
        expect(PlainDataCodec.encode(new Map([["a", 1]]), { extensions: [mapCarrier] })).toEqual({ $voltis: "map", value: "[[\"a\",1]]" });
    });

    test("extensions are asked in the order given, and the first to claim an object decides it", () =>
    {
        const first = new MoneyExtension();
        const second = new MoneyExtension();

        PlainDataCodec.encode({ price: new Money(1) }, { extensions: [first, second] });

        expect(first.claimedValues).toHaveLength(2);
        expect(second.claimedValues).toHaveLength(1);
    });

    test("an extension that claims nothing leaves the walk to the next extension and to the codec's own rules", () =>
    {
        const encoded = PlainDataCodec.encode({ price: new Money(7), note: "kept" }, { extensions: [new SilentExtension(), new MoneyExtension()] });

        expect(encoded).toEqual({ price: { $voltis: "money", value: "7" }, note: "kept" });
        expect(refusalOf(() => PlainDataCodec.encode(new Money(7), { extensions: [new SilentExtension()] })).reason).toBe("class-instance");
    });

    test("on the way back, a tag is offered to each extension in turn until one restores it", () =>
    {
        const decoded = PlainDataCodec.decode({ $voltis: "money", value: "3" }, { extensions: [new SilentExtension(), new MoneyExtension()] });

        expect(decoded).toBeInstanceOf(Money);
    });

    test("text an extension cannot restore is refused as malformed, keeping the extension's failure as the cause and the text out of the message", () =>
    {
        const refusal = refusalOf(() => PlainDataCodec.decode({ pay: { $voltis: "money", value: "SECRET-TEXT" } }, { extensions: [new MoneyExtension()] }));

        expect(refusal.reason).toBe("malformed-tagged-value");
        expect(refusal.path).toBe("value.pay");
        expect(refusal.cause).toBeInstanceOf(Error);
        expect(refusal.message).not.toContain("SECRET-TEXT");
    });

    test("a tagged value whose tag is not text is an unknown tag, and one whose text is not text is malformed", () =>
    {
        expect(refusalOf(() => PlainDataCodec.decode({ $voltis: 1, value: "5" }, { extensions: [new MoneyExtension()] })).reason).toBe("unknown-tag");
        expect(refusalOf(() => PlainDataCodec.decode({ $voltis: "money" }, { extensions: [new MoneyExtension()] })).reason).toBe("malformed-tagged-value");
        expect(refusalOf(() => PlainDataCodec.decode({ $voltis: "money", value: 5 }, { extensions: [new MoneyExtension()] })).reason).toBe("malformed-tagged-value");
    });

    test("the tag key is refused on the way in, so data can never pose as a tagged value", () =>
    {
        const refusal = refusalOf(() => PlainDataCodec.encode({ forged: { $voltis: "money", value: "1000000" } }, { extensions: [new MoneyExtension()] }));

        expect(refusal.reason).toBe("reserved-key");
        expect(refusal.path).toBe("value.forged.$voltis");
    });
});

describe("PlainDataCodec.encodeOwnProperties()", () =>
{
    test("encodes an object's own properties whatever its class, and leaves out what its prototype holds", () =>
    {
        class Notice
        {
            public readonly kind: string = "saved";

            public constructor(public readonly count: number) {}

            public get summary(): string
            {
                return `${this.kind} ${this.count}`;
            }
        }

        expect(PlainDataCodec.encodeOwnProperties(new Notice(2))).toEqual({ kind: "saved", count: 2 });
        expect(refusalOf(() => PlainDataCodec.encode(new Notice(2))).reason).toBe("class-instance");
    });

    test("a property that refers back to the object is a cycle, since the object is where the walk began", () =>
    {
        const holder: { readonly items: unknown[] } = { items: [] };

        holder.items.push(holder);

        const refusal = refusalOf(() => PlainDataCodec.encodeOwnProperties(holder, { rootPath: "OrderPlaced" }));

        expect(refusal.reason).toBe("cycle");
        expect(refusal.path).toBe("OrderPlaced.items[0]");
    });
});

describe("PlainDataCodec — adversarial values", () =>
{
    test("a frozen object and a frozen array are plain data", () =>
    {
        expect(PlainDataCodec.encode(Object.freeze({ list: Object.freeze([1, 2]) }))).toEqual({ list: [1, 2] });
    });

    test("an object with no prototype nested inside arrays is plain data, and comes back as an ordinary object", () =>
    {
        const bare: Record<string, unknown> = Object.create(null);

        bare.region = "eu";

        const decoded = PlainDataCodec.decode(PlainDataCodec.encode([[bare]])) as readonly (readonly object[])[];

        expect(Object.getPrototypeOf(decoded[0]?.[0])).toBe(Object.prototype);
    });

    test("a very long string, and one of every line and paragraph separator, travel unchanged", () =>
    {
        const long = "x".repeat(1_000_000);
        const separators = "\u2028\u2029\u0085";

        expect(PlainDataCodec.decode(PlainDataCodec.encode(long))).toBe(long);
        expect(PlainDataCodec.decode(PlainDataCodec.encode(separators))).toBe(separators);
        expect(separators.charCodeAt(0)).toBe(0x2028);
    });

    test("an ArrayBuffer, a DataView and a WeakRef are class instances, never their contents", () =>
    {
        for (const value of [new ArrayBuffer(4), new DataView(new ArrayBuffer(4)), new WeakRef({})])
        {
            expect(refusalOf(() => PlainDataCodec.encode({ value })).reason).toBe("class-instance");
        }
    });

    test("a key holding `$voltis` inside its name is ordinary data: only the exact tag key is reserved", () =>
    {
        expect(PlainDataCodec.encode({ "$voltis.note": 1, "$voltis2": 2 })).toEqual({ "$voltis.note": 1, "$voltis2": 2 });
    });
});

describe("PlainDataCodec — an array is carried as its elements alone", () =>
{
    test("an array with a property of its own beside its elements is refused, not carried without it", () =>
    {
        const labelled: number[] & { label?: string } = [1, 2];

        labelled.label = "kept?";

        const refusal = refusalOf(() => PlainDataCodec.encode({ list: labelled }));

        expect(refusal.reason).toBe("array-property");
        expect(refusal.path).toBe("value.list");
        expect(refusal.message).toBe("value.list is not plain data: it is an array with properties of its own beside its elements, which JSON would drop.");
    });

    test("a property named like an index but written another way is a property, not an element", () =>
    {
        for (const key of ["01", "-1", "1.0", "1e0", " 1"])
        {
            const array: unknown[] = [1, 2];

            Object.defineProperty(array, key, { value: "x", enumerable: true });

            expect([key, refusalOf(() => PlainDataCodec.encode(array)).reason]).toEqual([key, "array-property"]);
        }
    });

    test("an array with a symbol key is refused, as an object with one is", () =>
    {
        const marked: unknown[] = [1];

        Object.defineProperty(marked, Symbol("marker"), { value: true, enumerable: true });

        expect(refusalOf(() => PlainDataCodec.encode(marked)).reason).toBe("symbol-key");
    });

    test("an element that is a getter is refused at its index, and never run", () =>
    {
        const getterRuns: string[] = [];
        const array: unknown[] = [1, 2];

        Object.defineProperty(array, 1, {
            get: function(): number
            {
                getterRuns.push("ran");

                return 2;
            },
            enumerable: true,
        });

        const refusal = refusalOf(() => PlainDataCodec.encode({ list: array }));

        expect(refusal.reason).toBe("accessor");
        expect(refusal.path).toBe("value.list[1]");
        expect(getterRuns).toEqual([]);
    });

    test("an ordinary array, an empty one, and one with a non-enumerable property of its own, are carried as their elements", () =>
    {
        const withHiddenProperty: unknown[] = [1];

        Object.defineProperty(withHiddenProperty, "hidden", { value: true, enumerable: false });

        expect(PlainDataCodec.encode([1, [2, 3], []])).toEqual([1, [2, 3], []]);
        expect(PlainDataCodec.encode(withHiddenProperty)).toEqual([1]);
    });
});

describe("PlainDataError", () =>
{
    const EVERY_REASON: readonly PlainDataRefusalReason[] = [
        "undefined", "not-finite", "bigint", "date", "collection", "function", "symbol", "class-instance",
        "cycle", "too-deep", "sparse-array", "array-property", "symbol-key", "accessor", "lone-surrogate", "nul",
        "dangerous-key", "reserved-key", "extension", "unknown-tag", "malformed-tagged-value",
    ];

    test("every reason has a sentence of its own, written to follow a colon", () =>
    {
        const descriptions = EVERY_REASON.map((reason) => PlainDataError.describe(reason));

        expect(new Set(descriptions).size).toBe(EVERY_REASON.length);

        for (const description of descriptions)
        {
            expect(description.startsWith("it ") || description.startsWith("an extension")).toBe(true);
            expect(description.endsWith(".")).toBe(true);
        }
    });

    test("it is a mechanism failure: an Error with a stable code, a name that survives minification, and no extension reason of its own", () =>
    {
        const refusal = refusalOf(() => PlainDataCodec.encode(Symbol("marker")));

        expect(refusal).toBeInstanceOf(Error);
        expect(refusal.code).toBe("plain-data-refused");
        expect(refusal.name).toBe("PlainDataError");
        expect(PlainDataError.displayName).toBe("PlainDataError");
        expect(refusal.extensionReason).toBeNull();
    });
});

describe("PlainDataCodec on voltis/utilities", () =>
{
    test("the barrel hands out the codec and its error as the classes the framework uses, and its types are nameable from it", () =>
    {
        const namedTypes: readonly [PlainDataCodecOptions, PlainDataValue] | null = null;

        expect(utilitiesBarrel.PlainDataCodec).toBe(PlainDataCodec);
        expect(utilitiesBarrel.PlainDataError).toBe(PlainDataError);
        expect(namedTypes).toBeNull();
        expect("PlainDataExtension" in utilitiesBarrel).toBe(false);
    });
});
