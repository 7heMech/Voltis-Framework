import { describe, expect, test } from "bun:test";

import { Instant } from "#voltis/modules/DateTime/Instant";
import { SessionUserIdType } from "#voltis/modules/Session/Enums/SessionUserIdType";
import { SessionClosedError } from "#voltis/modules/Session/Errors/SessionClosedError";
import { SessionReservedKeyError } from "#voltis/modules/Session/Errors/SessionReservedKeyError";
import { SessionValueError } from "#voltis/modules/Session/Errors/SessionValueError";
import { FormerSessionKey } from "#voltis/modules/Session/FormerSessionKey";
import { SessionFrameworkKeys } from "#voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionIdentity } from "#voltis/modules/Session/Internal/SessionIdentity";
import { SessionState } from "#voltis/modules/Session/Internal/SessionState";
import { SessionToken } from "#voltis/modules/Session/Internal/SessionToken";
import { RequestSession } from "#voltis/modules/Session/RequestSession";
import { SessionKey } from "#voltis/modules/Session/SessionKey";
import { SessionSchema } from "#voltis/modules/Session/SessionSchema";
import type { SessionRecord } from "#voltis/modules/Session/Types/SessionRecord";
import { FailureCapture } from "#voltis/modules/Testing/Internal/Assertions/FailureCapture";
import { testRequest } from "#voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { installCapturingLogger } from "#voltis/modules/Testing/Internal/Logging/LoggingTestHelpers";
import type { PlainDataValue } from "#voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";
import { ErrorBag } from "#voltis/modules/Validation/ErrorBag";

/**
 * `RequestSession` is the session application code holds, through
 * `context.session`. These cases pin its data members, its flash helpers
 * and three guarantees that hold for every member: none can be used once
 * the response is finalised, none leaks what the session keeps private,
 * the hash of its ID above all, and none that takes an application's key
 * reaches a value the framework keeps for itself, such as the CSRF token.
 */

const CartSession = SessionSchema.define("cart", {
    items: SessionSchema.value<readonly { readonly sku: string }[]>(),
    coupon: SessionSchema.value<string>(),
    formerItems: SessionSchema.former<readonly string[]>("items_v1"),
});

const NoticeSession = SessionSchema.define("notice", { status: SessionSchema.value<string>() });

const NEVER_FLASHED_NAME_PARTS: readonly string[] = ["password"];

type Built = {
    readonly session: RequestSession;
    readonly state: SessionState;
    readonly identity: SessionIdentity;
    readonly record: SessionRecord;
    readonly firstUses: () => number;
};

/** A request's session over a stored record holding `values`. */
function sessionOver(values: Readonly<Record<string, PlainDataValue>> = {}): Built
{
    let firstUses = 0;
    const record: SessionRecord = {
        id: Bun.randomUUIDv7(),
        tokenHash: SessionToken.issue().hash,
        userId: 42,
        values: values,
        ipAddress: "203.0.113.9",
        userAgent: "Mozilla/5.0",
        createdAt: Instant.fromEpochMilliseconds(1_700_000_000_000),
        lastActivityAt: Instant.fromEpochMilliseconds(1_700_000_100_000),
        expiresAt: Instant.fromEpochMilliseconds(1_800_000_000_000),
    };
    const state = new SessionState(record.values, () =>
    {
        firstUses += 1;
    });
    const identity = new SessionIdentity(record);
    const session = new RequestSession(state, identity, {
        neverFlashedInputNameParts: NEVER_FLASHED_NAME_PARTS,
        neverFlashedInputNames: [],
        userIdType: SessionUserIdType.Bigint,
        userAgent: record.userAgent,
        revokeOtherSessions: async () => 0,
    });

    return { session: session, state: state, identity: identity, record: record, firstUses: () => firstUses };
}

/**
 * One call of every public member, keyed by its name. The closed-session
 * case checks this table names every member of the class, so a member
 * added later cannot skip the check unseen.
 */
const EVERY_MEMBER: Readonly<Record<string, (session: RequestSession) => unknown>> = {
    id: (session) => session.id,
    userId: (session) => session.userId,
    createdAt: (session) => session.createdAt,
    lastActivityAt: (session) => session.lastActivityAt,
    expiresAt: (session) => session.expiresAt,
    device: (session) => session.device,
    regenerate: (session) => session.regenerate(),
    invalidate: (session) => session.invalidate(),
    attachUser: (session) => session.attachUser(7),
    detachUser: (session) => session.detachUser(),
    revokeOthers: (session) => session.revokeOthers(),
    csrfToken: (session) => session.csrfToken(),
    verifyCsrfToken: (session) => session.verifyCsrfToken("candidate"),
    get: (session) => session.get(CartSession.coupon),
    has: (session) => session.has(CartSession.coupon),
    put: (session) => session.put(CartSession.coupon, "SPRING"),
    forget: (session) => session.forget(CartSession.coupon),
    pull: (session) => session.pull(CartSession.coupon),
    all: (session) => session.all(),
    flush: (session) => session.flush(),
    flash: (session) => session.flash(NoticeSession.status, "Saved"),
    reflash: (session) => session.reflash(),
    keep: (session) => session.keep(NoticeSession.status),
    flashErrors: (session) => session.flashErrors({ email: ["Email is taken."] }),
    errors: (session) => session.errors(),
    flashInput: (session) => session.flashInput({ name: "Ada" }),
    oldInput: (session) => session.oldInput(),
};

/** Runs `use`, awaiting it when it answers a promise, and hands back what it threw. */
async function thrownBy(use: () => unknown): Promise<unknown>
{
    try
    {
        await use();

        return null;
    }
    catch (failure)
    {
        return failure;
    }
}

describe("RequestSession — once the response is finalised", () =>
{
    test("the table of members names every public member the class has", () =>
    {
        const prototypeMembers = Object.getOwnPropertyNames(RequestSession.prototype).filter((name) => name !== "constructor");

        expect(prototypeMembers.toSorted()).toEqual(Object.keys(EVERY_MEMBER).toSorted());
    });

    for (const [memberName, useMember] of Object.entries(EVERY_MEMBER))
    {
        test(`${memberName} throws SessionClosedError, naming it, and changes nothing`, async () =>
        {
            const built = sessionOver({ "cart.coupon": "SPRING" });

            built.state.close();

            const failure = await thrownBy(() => useMember(built.session));

            expect(failure).toBeInstanceOf(SessionClosedError);
            expect((failure as SessionClosedError).member.startsWith(memberName)).toBe(true);
            expect((failure as SessionClosedError).code).toBe("session-closed");
            expect(built.state.hasChanges).toBe(false);
            expect(built.identity.isRotationRequested).toBe(false);
            expect(built.identity.wasInvalidated).toBe(false);
        });
    }
});

describe("RequestSession — the first use marks the response", () =>
{
    test("building the session is not a use, and the first member used is, once", () =>
    {
        const built = sessionOver();

        expect(built.firstUses()).toBe(0);

        built.session.has(CartSession.coupon);
        built.session.get(CartSession.coupon);

        expect(built.firstUses()).toBe(1);
    });

    for (const [memberName, useMember] of Object.entries(EVERY_MEMBER))
    {
        test(`${memberName} counts as a use`, async () =>
        {
            const built = sessionOver();

            await thrownBy(() => useMember(built.session));

            expect(built.firstUses()).toBe(1);
        });
    }
});

describe("RequestSession — nothing private leaves through the object itself", () =>
{
    test("an inspected, serialised or enumerated session shows neither the hash of its ID, its CSRF token nor its values", () =>
    {
        const built = sessionOver({ "cart.coupon": "SECRET-COUPON" });
        const csrfToken = built.session.csrfToken();
        const views = [
            Bun.inspect(built.session, { depth: 20 }),
            JSON.stringify(built.session),
            JSON.stringify(Object.getOwnPropertyNames(built.session)),
            JSON.stringify(Reflect.ownKeys(built.session).map(String)),
            JSON.stringify(structuredClone(built.session)),
            String(built.session),
        ];

        for (const view of views)
        {
            expect(view).not.toContain(built.record.tokenHash);
            expect(view).not.toContain(csrfToken);
            expect(view).not.toContain("SECRET-COUPON");
        }
    });

    test("the session object holds no own property at all", () =>
    {
        expect(Reflect.ownKeys(sessionOver().session)).toEqual([]);
    });
});

describe("RequestSession — values", () =>
{
    test("get() hands back the stored value, frozen, and undefined for a key the session does not hold", () =>
    {
        const built = sessionOver({ "cart.items": [{ sku: "A" }] });
        const items = built.session.get(CartSession.items);

        expect(items).toEqual([{ sku: "A" }]);
        expect(Object.isFrozen(items)).toBe(true);
        expect(built.session.get(CartSession.coupon)).toBeUndefined();
    });

    test("put() stores a value the same request reads back, and refuses one that is not plain data", () =>
    {
        const built = sessionOver();

        built.session.put(CartSession.coupon, "SPRING");

        expect(built.session.get(CartSession.coupon)).toBe("SPRING");

        const refusal = FailureCapture.thrown(() => built.session.put(CartSession.items, [{ sku: Symbol("x") as unknown as string }]), SessionValueError);

        expect(refusal.path).toBe("cart.items[0].sku");
    });

    test("pull() reads a value and removes it, a former name's included", () =>
    {
        const built = sessionOver({ "cart.items_v1": ["A", "B"] });

        expect(built.session.pull(CartSession.formerItems)).toEqual(["A", "B"]);
        expect(built.session.has(CartSession.formerItems)).toBe(false);
        expect(built.state.removedKeyNames()).toEqual(["cart.items_v1"]);
    });

    test("forget() removes one value, and has() answers by the stored key", () =>
    {
        const built = sessionOver({ "cart.coupon": "SPRING" });

        expect(built.session.has(CartSession.coupon)).toBe(true);

        built.session.forget(CartSession.coupon);

        expect(built.session.has(CartSession.coupon)).toBe(false);
    });

    test("all() hands back every value application code stored, frozen, and none of the framework's own", () =>
    {
        const built = sessionOver({ "cart.coupon": "SPRING", [SessionFrameworkKeys.CSRF_TOKEN]: "token", [SessionFrameworkKeys.FLASHED_NOW]: ["notice.status"] });
        const all = built.session.all();

        expect(all).toEqual({ "cart.coupon": "SPRING" });
        expect(Object.isFrozen(all)).toBe(true);
    });

    test("all() leaves out a stored value it cannot read back, rather than failing", () =>
    {
        const capture = installCapturingLogger();

        try
        {
            const built = sessionOver({ "cart.coupon": "SPRING", "cart.items": { $voltis: "money", value: "5" } });

            expect(built.session.all()).toEqual({ "cart.coupon": "SPRING" });
        }
        finally
        {
            capture.restore();
        }
    });

    test("regression: a stored row edited to hold a top-level `__proto__` key never sets the prototype of what all() hands back", () =>
    {
        const built = sessionOver(JSON.parse('{"__proto__": {"isAdmin": true}, "cart.coupon": "SPRING"}'));
        const all = built.session.all() as Record<string, unknown>;

        expect(Object.getPrototypeOf(all)).toBe(Object.prototype);
        expect("isAdmin" in all).toBe(false);
        expect(all["cart.coupon"]).toBe("SPRING");
    });

    test("flush() removes every value application code stored, and keeps the framework's own", () =>
    {
        const built = sessionOver({ "cart.coupon": "SPRING", "notice.status": "Saved", [SessionFrameworkKeys.CSRF_TOKEN]: "token" });

        built.session.flush();

        expect(built.session.all()).toEqual({});
        expect(built.state.has(SessionFrameworkKeys.CSRF_TOKEN)).toBe(true);
    });
});

describe("RequestSession — flashed errors and input", () =>
{
    test("flashErrors() takes an error bag or a record of messages, and errors() reads them by field", () =>
    {
        const bag = new ErrorBag();

        bag.add("email", "Email is taken.");
        bag.add("email", "Email is too long.");

        const fromBag = sessionOver();
        const fromRecord = sessionOver();

        fromBag.session.flashErrors(bag);
        fromRecord.session.flashErrors({ name: ["Name is required."] });

        expect(fromBag.session.errors()).toEqual({ email: ["Email is taken.", "Email is too long."] });
        expect(fromRecord.session.errors()).toEqual({ name: ["Name is required."] });
        expect(Object.isFrozen(fromBag.session.errors())).toBe(true);
    });

    test("errors() and oldInput() read as empty when nothing was flashed, or when what is stored is not the shape they hold", () =>
    {
        expect(sessionOver().session.errors()).toEqual({});
        expect(sessionOver().session.oldInput()).toEqual({});
        expect(sessionOver({ [SessionFrameworkKeys.ERRORS]: ["not", "a", "record"] }).session.errors()).toEqual({});
        expect(sessionOver({ [SessionFrameworkKeys.OLD_INPUT]: "text" }).session.oldInput()).toEqual({});
    });

    test("errors() keeps only the text messages of a stored record edited by hand", () =>
    {
        const built = sessionOver({ [SessionFrameworkKeys.ERRORS]: { email: ["Taken.", 5, null], name: "not a list" } });

        expect(built.session.errors()).toEqual({ email: ["Taken."] });
    });

    test("flashInput() keeps the input but the never-flashed names, at any depth, and every file", () =>
    {
        const built = sessionOver();

        built.session.flashInput({
            name: "Ada",
            password: "hunter2",
            account: { email: "ada@example.test", current_password: "old", password_confirmation: "hunter2" },
            avatar: new File(["image"], "avatar.png"),
            documents: [new File(["pdf"], "cv.pdf"), "kept note", { password: "nested", label: "kept" }],
        });

        expect(built.session.oldInput()).toEqual({
            name: "Ada",
            account: { email: "ada@example.test" },
            documents: ["kept note", { label: "kept" }],
        });
    });

    test("regression: flashInput() drops password fields from a request body as the framework parses it, an object with no prototype", async () =>
    {
        const request = testRequest(new Request("http://app.test/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ name: "Ada", password: "hunter2", profile: { password_confirmation: "hunter2", city: "London" } }),
        }));
        const input = await request.body.all();
        const built = sessionOver();

        expect(Object.getPrototypeOf(input)).toBeNull();

        built.session.flashInput(input);

        expect(built.session.oldInput()).toEqual({ name: "Ada", profile: { city: "London" } });
        expect(JSON.stringify(built.state.encodedValues())).not.toContain("hunter2");
    });

    test("a multipart body's uploaded file is never flashed", async () =>
    {
        const form = new FormData();

        form.append("name", "Ada");
        form.append("resume", new File(["secret contents"], "resume.pdf"));

        const input = await testRequest(new Request("http://app.test/apply", { method: "POST", body: form })).body.all();
        const built = sessionOver();

        built.session.flashInput(input);

        expect(built.session.oldInput()).toEqual({ name: "Ada" });
    });

    test("input holding a key named __proto__ is refused by name, at its place in the input, and nothing of it is flashed or polluted", () =>
    {
        const built = sessionOver();
        const polluting: Record<string, unknown> = JSON.parse('{"name": "Ada", "profile": {"__proto__": {"isAdmin": true}}}');
        const refusal = FailureCapture.thrown(() => built.session.flashInput(polluting), SessionValueError);

        expect(refusal.reason).toBe("dangerous-key");
        expect(refusal.path).toBe("input.profile");
        expect(refusal.message).toBe("A session cannot store input.profile: it has a prototype-polluting key, an own __proto__ or a constructor.prototype.");
        expect(refusal.storedKey).toBe(SessionFrameworkKeys.OLD_INPUT);
        expect((refusal.cause as SessionValueError).path).toBe(`${SessionFrameworkKeys.OLD_INPUT}.profile`);
        expect(built.state.has(SessionFrameworkKeys.OLD_INPUT)).toBe(false);
        expect(({} as Record<string, unknown>)["isAdmin"]).toBeUndefined();
    });

    test("a form field holding a NUL character, which a request can send, is refused at its place in the input, and nothing is flashed", async () =>
    {
        // `%00` decodes to U+0000, which the database refuses inside a stored
        // document, so the input cannot be kept in the session as it was sent.
        const input = await testRequest(new Request("http://app.test/apply", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: "name=Ada&profile[bio]=a%00b",
        })).body.all();
        const built = sessionOver();

        const refusal = FailureCapture.thrown(() => built.session.flashInput(input), SessionValueError);

        expect(refusal.reason).toBe("nul");
        expect(refusal.path).toBe("input.profile.bio");
        expect(built.state.has(SessionFrameworkKeys.OLD_INPUT)).toBe(false);
    });

    test("a refusal at the top of the input names the input itself, and one inside a list names its index", () =>
    {
        const atTheTop = FailureCapture.thrown(() => sessionOver().session.flashInput(JSON.parse('{"__proto__": {"isAdmin": true}}')), SessionValueError);
        const inAList = FailureCapture.thrown(() => sessionOver().session.flashInput({ tags: ["a", new Date(0)] }), SessionValueError);

        expect(atTheTop.path).toBe("input");
        expect(inAList.path).toBe("input.tags[1]");
        expect(inAList.reason).toBe("date");
    });

    test("a never-flashed name is matched whatever its case, at any depth", () =>
    {
        const built = sessionOver();

        built.session.flashInput({
            name: "Ada",
            Password: "one",
            PASSWORD_CONFIRMATION: "two",
            account: { Current_Password: "three", email: "ada@example.test" },
        });

        expect(built.session.oldInput()).toEqual({ name: "Ada", account: { email: "ada@example.test" } });
        expect(JSON.stringify(built.state.encodedValues())).not.toMatch(/one|two|three/u);
    });

    test("a whole name configured in another case still matches, and a name that only contains it is kept", () =>
    {
        let firstUses = 0;
        const state = new SessionState({}, () =>
        {
            firstUses += 1;
        });
        const session = new RequestSession(state, new SessionIdentity(null), {
            neverFlashedInputNameParts: [],
            neverFlashedInputNames: ["API_Token"],
            userIdType: SessionUserIdType.Bigint,
            userAgent: null,
            revokeOtherSessions: async () => 0,
        });

        session.flashInput({ api_token: "secret", old_api_token_hint: "kept", name: "Ada" });

        expect(session.oldInput()).toEqual({ old_api_token_hint: "kept", name: "Ada" });
        expect(firstUses).toBe(1);
    });
});

describe("RequestSession — a key that names one of the framework's own values", () =>
{
    /** The CSRF token the session holds, in the stored token's shape: 43 characters of base64url. */
    const STORED_CSRF_TOKEN = "A".repeat(43);

    /** What the Auth module keeps of a session's sign-in as another user. */
    const STORED_IMPERSONATION = { impersonatedUserId: 7, startedAtMs: 1_700_000_000_000, maxDurationMs: 3_600_000, readOnly: true };

    /**
     * Each member that takes an application's key, called with `key`. A
     * key made by `SessionSchema.define()` can never name a stored key
     * that begins with `$`, so each case builds its key by hand, as code
     * that tried to reach the framework's values would.
     */
    const MEMBERS_TAKING_A_KEY: Readonly<Record<string, (session: RequestSession, key: SessionKey<string>) => unknown>> = {
        "get()": (session, key) => session.get(key),
        "has()": (session, key) => session.has(key),
        "put()": (session, key) => session.put(key, "written by the application"),
        "forget()": (session, key) => session.forget(key),
        "pull()": (session, key) => session.pull(key),
        "flash()": (session, key) => session.flash(key, "flashed by the application"),
        "keep()": (session, key) => session.keep(key),
    };

    /** Each member that also takes a key for a name a value used to be stored under. */
    const MEMBERS_TAKING_A_FORMER_KEY: Readonly<Record<string, (session: RequestSession, key: FormerSessionKey<string>) => unknown>> = {
        "get()": (session, key) => session.get(key),
        "has()": (session, key) => session.has(key),
        "forget()": (session, key) => session.forget(key),
        "pull()": (session, key) => session.pull(key),
    };

    /** A session holding the framework's own values beside one of the application's. */
    function sessionHoldingFrameworkValues(): Built
    {
        return sessionOver({
            [SessionFrameworkKeys.CSRF_TOKEN]: STORED_CSRF_TOKEN,
            [SessionFrameworkKeys.AUTH_IMPERSONATION]: STORED_IMPERSONATION,
            "cart.coupon": "SPRING",
        });
    }

    /** Asserts the framework's values are as they were stored, and nothing in the session changed. */
    function expectFrameworkValuesUntouched(built: Built): void
    {
        expect(built.state.csrfToken()).toBe(STORED_CSRF_TOKEN);
        expect(built.state.read(SessionFrameworkKeys.AUTH_IMPERSONATION)).toEqual(STORED_IMPERSONATION);
        expect(built.state.hasChanges).toBe(false);
    }

    test.each(Object.entries(MEMBERS_TAKING_A_KEY))("%s refuses a key whose stored name is the CSRF token's, with SessionReservedKeyError naming it, and leaves the token as it was", (_memberName, useMember) =>
    {
        const built = sessionHoldingFrameworkValues();
        const refusal = FailureCapture.thrown(() => useMember(built.session, new SessionKey<string>(SessionFrameworkKeys.CSRF_TOKEN)), SessionReservedKeyError);

        expect([refusal.code, refusal.storedKey]).toEqual(["session-key-reserved", SessionFrameworkKeys.CSRF_TOKEN]);
        expect(refusal.message).toContain(`The session key '${SessionFrameworkKeys.CSRF_TOKEN}' cannot be used`);
        expectFrameworkValuesUntouched(built);
    });

    test.each(Object.entries(MEMBERS_TAKING_A_FORMER_KEY))("%s refuses a former key whose stored name begins with $, and leaves the framework's values as they were", (_memberName, useMember) =>
    {
        const built = sessionHoldingFrameworkValues();
        const refusal = FailureCapture.thrown(() => useMember(built.session, new FormerSessionKey<string>(SessionFrameworkKeys.AUTH_IMPERSONATION)), SessionReservedKeyError);

        expect(refusal.storedKey).toBe(SessionFrameworkKeys.AUTH_IMPERSONATION);
        expectFrameworkValuesUntouched(built);
    });

    test.each([
        ["the CSRF token's", SessionFrameworkKeys.CSRF_TOKEN],
        ["the sign-in as another user's", SessionFrameworkKeys.AUTH_IMPERSONATION],
        ["the sessions-invalidated stamp's", SessionFrameworkKeys.AUTH_SESSIONS_INVALIDATED_STAMP],
        ["the flashed input's", SessionFrameworkKeys.OLD_INPUT],
        ["the flashed errors'", SessionFrameworkKeys.ERRORS],
        ["one the framework does not use yet", "$reserved_for_later"],
        ["the bare prefix", "$"],
    ])("put() refuses %s stored name, so no application write can overwrite a framework value", (_label, storedKey) =>
    {
        const built = sessionHoldingFrameworkValues();
        const refusal = FailureCapture.thrown(() => built.session.put(new SessionKey<string>(storedKey), "overwritten"), SessionReservedKeyError);

        expect(refusal.storedKey).toBe(storedKey);
        expectFrameworkValuesUntouched(built);
    });

    test("a stored name with a $ after its namespace is the application's own, and is read and written as one", () =>
    {
        const built = sessionHoldingFrameworkValues();
        const keyWithDollarInside = new SessionKey<string>("cart.$discount");

        built.session.put(keyWithDollarInside, "TEN-OFF");

        expect(built.session.get(keyWithDollarInside)).toBe("TEN-OFF");
        expect(built.state.csrfToken()).toBe(STORED_CSRF_TOKEN);
    });
});
