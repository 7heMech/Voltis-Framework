import { describe, expect, test } from "bun:test";

import { SessionSchemaError } from "@voltis/modules/Session/Errors/SessionSchemaError";
import { FormerSessionKey } from "@voltis/modules/Session/FormerSessionKey";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionKey } from "@voltis/modules/Session/SessionKey";
import { SessionSchema } from "@voltis/modules/Session/SessionSchema";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";

/**
 * `SessionSchema.define()` is where a module's session values get the
 * keys they are stored under. A stored key outlives a deploy, so these
 * cases pin how one is formed, and that no schema can form a key in the
 * framework's own area, whose keys all start with `$`.
 */

const NAMESPACE_RULE = "its namespace must be lowercase letters, digits and underscores, starting with a letter.";

const STORED_NAME_RULE = "would be stored under a name that is not letters, digits and underscores, starting with a letter.";

function schemaRefusal(work: () => unknown): SessionSchemaError
{
    return FailureCapture.thrown(work, SessionSchemaError);
}

describe("SessionSchema.define() — the keys it hands back", () =>
{
    test("each entry's key is its namespace and its name joined by a dot, or the name storedAs gives", () =>
    {
        const CartSession = SessionSchema.define("cart", {
            items: SessionSchema.value<readonly string[]>(),
            coupon: SessionSchema.value<string>({ storedAs: "coupon_v2" }),
        });

        expect(CartSession.items).toBeInstanceOf(SessionKey);
        expect(CartSession.items.storedKey).toBe("cart.items");
        expect(CartSession.coupon.storedKey).toBe("cart.coupon_v2");
        expect(CartSession.items.kind).toBe("value");
    });

    test("a former name gets a key of its own kind, under the name it was stored under", () =>
    {
        const CartSession = SessionSchema.define("cart", {
            items: SessionSchema.value<readonly string[]>({ storedAs: "items_v2" }),
            formerItems: SessionSchema.former<string>("items"),
        });

        expect(CartSession.formerItems).toBeInstanceOf(FormerSessionKey);
        expect(CartSession.formerItems.kind).toBe("former");
        expect(CartSession.formerItems.storedKey).toBe("cart.items");
    });

    test("the schema and each key are frozen, so a stored key cannot be changed after it is declared", () =>
    {
        const NoticeSession = SessionSchema.define("notice", { status: SessionSchema.value<string>() });

        expect(Object.isFrozen(NoticeSession)).toBe(true);
        expect(Object.isFrozen(NoticeSession.status)).toBe(true);
        expect(() =>
        {
            (NoticeSession.status as { storedKey: string }).storedKey = "$csrf_token";
        }).toThrow();
        expect(NoticeSession.status.storedKey).toBe("notice.status");
    });

    test("an empty schema is allowed, and hands back no keys", () =>
    {
        expect(Object.keys(SessionSchema.define("empty", {}))).toEqual([]);
    });

    test("entry names that Object.prototype also uses are ordinary entries", () =>
    {
        const OddSession = SessionSchema.define("odd", {
            constructor: SessionSchema.value<string>(),
            toString: SessionSchema.value<string>(),
            hasOwnProperty: SessionSchema.value<string>(),
        });

        expect(OddSession.constructor.storedKey).toBe("odd.constructor");
        expect(OddSession.toString.storedKey).toBe("odd.toString");
        expect(OddSession.hasOwnProperty.storedKey).toBe("odd.hasOwnProperty");
    });

    test("two schemas declared with one namespace share its keys: nothing tells them apart", () =>
    {
        const first = SessionSchema.define("shared", { value: SessionSchema.value<number>() });
        const second = SessionSchema.define("shared", { value: SessionSchema.value<string>() });

        expect(first.value.storedKey).toBe(second.value.storedKey);
    });
});

describe("SessionSchema.define() — namespaces it refuses", () =>
{
    const REFUSED_NAMESPACES: readonly (readonly [string, unknown])[] = [
        ["an empty namespace", ""],
        ["one with a capital", "Cart"],
        ["one starting with a digit", "1cart"],
        ["one starting with an underscore", "_cart"],
        ["one starting with `$`, the framework's prefix", "$cart"],
        ["one holding a dot, which joins a key's parts", "cart.items"],
        ["one holding a dash", "shopping-cart"],
        ["one holding a space", "shopping cart"],
        ["one holding a letter outside ASCII", "café"],
        ["one holding a NUL", "cart\x00"],
        ["a number", 42],
        ["null", null],
    ];

    for (const [label, namespace] of REFUSED_NAMESPACES)
    {
        test(`${label} is refused, by the namespace rule`, () =>
        {
            const refusal = schemaRefusal(() => SessionSchema.define(namespace as string, { value: SessionSchema.value<number>() }));

            expect(refusal.message).toContain(NAMESPACE_RULE);
            expect(refusal.code).toBe("session-schema-invalid");
        });
    }

    test("digits and underscores after the first letter are allowed", () =>
    {
        expect(SessionSchema.define("cart_v2", { items: SessionSchema.value<number>() }).items.storedKey).toBe("cart_v2.items");
    });
});

describe("SessionSchema.define() — stored names it refuses", () =>
{
    const REFUSED_STORED_NAMES: readonly (readonly [string, string])[] = [
        ["one starting with `$`, which no schema may form", "$csrf_token"],
        ["one holding a dot", "items.v2"],
        ["one starting with a digit", "2items"],
        ["one starting with an underscore", "_items"],
        ["an empty one", ""],
        ["one holding a space", "the items"],
        ["one holding a line break", "items\nv2"],
    ];

    for (const [label, storedName] of REFUSED_STORED_NAMES)
    {
        test(`storedAs as ${label} is refused, by the stored-name rule`, () =>
        {
            const refusal = schemaRefusal(() => SessionSchema.define("cart", { items: SessionSchema.value<number>({ storedAs: storedName }) }));

            expect(refusal.message).toContain(STORED_NAME_RULE);
            expect(refusal.message).toContain("'items'");
        });

        test(`a former name as ${label} is refused, by the stored-name rule`, () =>
        {
            const refusal = schemaRefusal(() => SessionSchema.define("cart", { formerItems: SessionSchema.former<number>(storedName) }));

            expect(refusal.message).toContain(STORED_NAME_RULE);
        });
    }

    test("an entry named `__proto__`, as data can name one, is refused before it could touch the schema's prototype", () =>
    {
        const entries: Record<string, ReturnType<typeof SessionSchema.value<number>>> = JSON.parse("{}");

        Object.defineProperty(entries, "__proto__", { value: SessionSchema.value<number>(), enumerable: true });

        const refusal = schemaRefusal(() => SessionSchema.define("cart", entries));

        expect(refusal.message).toContain("'__proto__'");
        expect(refusal.message).toContain(STORED_NAME_RULE);
    });

    test("an entry name that is not a stored name, with no storedAs, is refused as its own stored name", () =>
    {
        const refusal = schemaRefusal(() => SessionSchema.define("cart", { "line-items": SessionSchema.value<number>() }));

        expect(refusal.message).toContain("'line-items'");
        expect(refusal.message).toContain(STORED_NAME_RULE);
    });
});

describe("SessionSchema.define() — two entries under one stored key", () =>
{
    test("a storedAs that repeats another entry's name is refused, naming both entries and the key", () =>
    {
        const refusal = schemaRefusal(() => SessionSchema.define("cart", {
            items: SessionSchema.value<number>(),
            lines: SessionSchema.value<number>({ storedAs: "items" }),
        }));

        expect(refusal.message).toContain("the entries 'items' and 'lines' would both be stored under 'cart.items'.");
    });

    test("a former name that is a current value's stored name is refused too, since reading it would read the current value", () =>
    {
        const refusal = schemaRefusal(() => SessionSchema.define("cart", {
            items: SessionSchema.value<number>(),
            formerItems: SessionSchema.former<string>("items"),
        }));

        expect(refusal.message).toContain("would both be stored under 'cart.items'.");
    });
});

describe("SessionSchema.define() — the framework's own keys stay out of reach", () =>
{
    const FRAMEWORK_KEYS: string[] = [
        SessionFrameworkKeys.CSRF_TOKEN,
        SessionFrameworkKeys.ERRORS,
        SessionFrameworkKeys.OLD_INPUT,
        SessionFrameworkKeys.FLASHED_NOW,
        SessionFrameworkKeys.FLASHED_BEFORE,
        SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP,
        SessionFrameworkKeys.AUTH_IMPERSONATION,
    ];

    test.each(FRAMEWORK_KEYS)("an entry named %s, with no storedAs, is refused by the stored-name rule", (frameworkKey) =>
    {
        const refusal = schemaRefusal(() => SessionSchema.define("cart", { [frameworkKey]: SessionSchema.value<string>() }));

        expect(refusal.message).toContain(`'${frameworkKey}'`);
        expect(refusal.message).toContain(STORED_NAME_RULE);
    });

    test.each(FRAMEWORK_KEYS)("%s as a storedAs, and as a former name, is refused by the stored-name rule", (frameworkKey) =>
    {
        expect(schemaRefusal(() => SessionSchema.define("cart", { token: SessionSchema.value<string>({ storedAs: frameworkKey }) })).message).toContain(STORED_NAME_RULE);
        expect(schemaRefusal(() => SessionSchema.define("cart", { formerToken: SessionSchema.former<string>(frameworkKey) })).message).toContain(STORED_NAME_RULE);
    });

    test("a $ anywhere in a stored name is refused, not only at its start", () =>
    {
        expect(schemaRefusal(() => SessionSchema.define("cart", { items: SessionSchema.value<number>({ storedAs: "items$" }) })).message).toContain(STORED_NAME_RULE);
    });

    test("every key a schema hands back begins with its namespace, so none begins with the framework's $", () =>
    {
        const CheckoutSession = SessionSchema.define("checkout", {
            csrf_token: SessionSchema.value<string>(),
            errors: SessionSchema.value<string>({ storedAs: "old_input" }),
        });

        expect([CheckoutSession.csrf_token.storedKey, CheckoutSession.errors.storedKey]).toEqual(["checkout.csrf_token", "checkout.old_input"]);
        expect([CheckoutSession.csrf_token.storedKey, CheckoutSession.errors.storedKey].some((storedKey) => SessionFrameworkKeys.isFrameworkKey(storedKey))).toBe(false);
    });
});
