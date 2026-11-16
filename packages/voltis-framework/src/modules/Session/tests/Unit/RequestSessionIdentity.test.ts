import { describe, expect, spyOn, test } from "bun:test";

import { Instant } from "@voltis/modules/DateTime/Instant";
import { Hasher } from "@voltis/modules/Hashing/Hasher";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionUserIdError } from "@voltis/modules/Session/Errors/SessionUserIdError";
import { SessionUserNotAttachedError } from "@voltis/modules/Session/Errors/SessionUserNotAttachedError";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionIdentity } from "@voltis/modules/Session/Internal/SessionIdentity";
import { SessionState } from "@voltis/modules/Session/Internal/SessionState";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import { FailureCapture } from "@voltis/modules/Testing/Internal/Assertions/FailureCapture";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/**
 * Who a request's session is, and what the request asks to change about
 * it: the identity members, user binding, the CSRF token and the device.
 * Every change is held for the request's one save, which the lifecycle's
 * integration tests pin; here, what each member does to the session the
 * request sees, and what it refuses.
 */

type Built = {
    readonly session: RequestSession;
    readonly state: SessionState;
    readonly identity: SessionIdentity;
    readonly revocations: { userId: SessionUserId; sparedSessionId: string | null }[];
};

const CHROME_ON_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function storedRecord(overrides: Partial<SessionRecord> = {}): SessionRecord
{
    return {
        id: Bun.randomUUIDv7(),
        tokenHash: SessionToken.issue().hash,
        userId: null,
        values: {},
        ipAddress: null,
        userAgent: CHROME_ON_MAC,
        createdAt: Instant.fromEpochMilliseconds(1_700_000_000_000),
        lastActivityAt: Instant.fromEpochMilliseconds(1_700_000_100_000),
        expiresAt: Instant.fromEpochMilliseconds(1_800_000_000_000),
        ...overrides,
    };
}

function sessionFor(
    record: SessionRecord | null,
    options: { readonly userIdType?: SessionUserIdType; readonly userAgent?: string | null; readonly values?: Readonly<Record<string, PlainDataValue>> } = {}
): Built
{
    const revocations: Built["revocations"] = [];
    const state = new SessionState(options.values ?? record?.values ?? null, () => undefined);
    const identity = new SessionIdentity(record);
    const session = new RequestSession(state, identity, {
        neverFlashedInputNames: [],
        userIdType: options.userIdType ?? SessionUserIdType.Bigint,
        userAgent: options.userAgent === undefined ? CHROME_ON_MAC : options.userAgent,
        revokeOtherSessions: async (userId, sparedSessionId) =>
        {
            revocations.push({ userId: userId, sparedSessionId: sparedSessionId });

            return 3;
        },
    });

    return { session: session, state: state, identity: identity, revocations: revocations };
}

describe("RequestSession — identity members", () =>
{
    test("a request with no stored session reads null for every identity member", () =>
    {
        const { session } = sessionFor(null);

        expect([session.id, session.userId, session.createdAt, session.lastActivityAt, session.expiresAt]).toEqual([null, null, null, null, null]);
    });

    test("a stored session's members read from the record it loaded, never the ID in the cookie", () =>
    {
        const record = storedRecord({ userId: 42 });
        const { session } = sessionFor(record);

        expect(session.id).toBe(record.id);
        expect(session.id).not.toBe(record.tokenHash);
        expect(session.userId).toBe(42);
        expect(session.createdAt?.equals(record.createdAt)).toBe(true);
        expect(session.lastActivityAt?.equals(record.lastActivityAt)).toBe(true);
        expect(session.expiresAt?.equals(record.expiresAt)).toBe(true);
    });
});

describe("RequestSession — attaching and detaching a user", () =>
{
    test("attachUser() makes the user the session's at once, asks for a new ID and drops the CSRF token", () =>
    {
        const built = sessionFor(storedRecord(), { values: { [SessionFrameworkKeys.CSRF_TOKEN]: "pre-login-token" } });

        built.session.attachUser(42);

        expect(built.session.userId).toBe(42);
        expect(built.identity.isRotationRequested).toBe(true);
        expect(built.identity.requestedUser).toEqual({ change: "set", userId: 42 });
        expect(built.state.has(SessionFrameworkKeys.CSRF_TOKEN)).toBe(false);
    });

    const REFUSED_BIGINT_IDS: readonly (readonly [string, unknown, string])[] = [
        ["a numeric string", "42", "a string"],
        ["a fraction", 4.2, "a number that is not a safe integer"],
        ["NaN", Number.NaN, "a number that is not a safe integer"],
        ["an infinity", Number.POSITIVE_INFINITY, "a number that is not a safe integer"],
        ["2^53, past the safe range", 2 ** 53, "a number that is not a safe integer"],
        ["a bigint", 42n, "a bigint"],
        ["null", null, "null"],
        ["an object", { id: 42 }, "an object"],
        ["undefined", undefined, "an undefined"],
    ];

    for (const [label, userId, receivedKind] of REFUSED_BIGINT_IDS)
    {
        test(`attachUser() on a bigint column refuses ${label}, naming it by kind, and changes nothing`, () =>
        {
            const built = sessionFor(storedRecord({ userId: 7 }), { values: { [SessionFrameworkKeys.CSRF_TOKEN]: "kept" } });
            const refusal = FailureCapture.thrown(() => built.session.attachUser(userId as SessionUserId), SessionUserIdError);

            expect(refusal.receivedKind).toBe(receivedKind);
            expect(refusal.expectedType).toBe("bigint");
            expect(built.session.userId).toBe(7);
            expect(built.identity.isRotationRequested).toBe(false);
            expect(built.state.has(SessionFrameworkKeys.CSRF_TOKEN)).toBe(true);
        });
    }

    test("the largest safe integer, 0 and a negative id fit a bigint column", () =>
    {
        for (const userId of [Number.MAX_SAFE_INTEGER, 0, -5])
        {
            const built = sessionFor(storedRecord());

            built.session.attachUser(userId);

            expect(built.session.userId).toBe(userId);
        }
    });

    test("a uuid column takes a uuid in either case, and refuses a number or a string that is not one", () =>
    {
        const uuid = "0193c2a1-8f3e-7c2a-9b1d-4e5f6a7b8c9d";
        const lower = sessionFor(storedRecord(), { userIdType: SessionUserIdType.Uuid });
        const upper = sessionFor(storedRecord(), { userIdType: SessionUserIdType.Uuid });

        lower.session.attachUser(uuid);
        upper.session.attachUser(uuid.toUpperCase());

        expect(lower.session.userId).toBe(uuid);
        expect(upper.session.userId).toBe(uuid.toUpperCase());

        for (const [userId, receivedKind] of [[42, "a number"], ["0193c2a1-8f3e-7c2a-9b1d", "a string that is not a uuid"], [`{${uuid}}`, "a string that is not a uuid"]] as const)
        {
            const refusal = FailureCapture.thrown(() => sessionFor(storedRecord(), { userIdType: SessionUserIdType.Uuid }).session.attachUser(userId), SessionUserIdError);

            expect([userId, refusal.receivedKind]).toEqual([userId, receivedKind]);
        }
    });

    test("a refusal names what it was given by kind, never its value", () =>
    {
        const refusal = FailureCapture.thrown(() => sessionFor(storedRecord()).session.attachUser("SECRET-USER-TOKEN" as unknown as number), SessionUserIdError);

        expect(refusal.message).not.toContain("SECRET-USER-TOKEN");
    });

    test("detachUser() leaves a session with no user, asks for a new ID and drops the CSRF token", () =>
    {
        const built = sessionFor(storedRecord({ userId: 42 }), { values: { [SessionFrameworkKeys.CSRF_TOKEN]: "signed-in-token" } });

        built.session.detachUser();

        expect(built.session.userId).toBeNull();
        expect(built.identity.isRotationRequested).toBe(true);
        expect(built.identity.requestedUser).toEqual({ change: "set", userId: null });
        expect(built.state.has(SessionFrameworkKeys.CSRF_TOKEN)).toBe(false);
    });

    test("detachUser() on a session with no user changes nothing, not even the ID", () =>
    {
        const built = sessionFor(storedRecord(), { values: { [SessionFrameworkKeys.CSRF_TOKEN]: "guest-token" } });

        built.session.detachUser();

        expect(built.identity.isRotationRequested).toBe(false);
        expect(built.identity.requestedUser).toEqual({ change: "unchanged" });
        expect(built.state.has(SessionFrameworkKeys.CSRF_TOKEN)).toBe(true);
    });
});

describe("RequestSession — regenerating and invalidating", () =>
{
    test("regenerate() asks for a new ID and keeps the values and the user", () =>
    {
        const built = sessionFor(storedRecord({ userId: 42, values: { "cart.coupon": "SPRING" } }));

        built.session.regenerate();

        expect(built.identity.isRotationRequested).toBe(true);
        expect(built.session.userId).toBe(42);
        expect(built.state.read("cart.coupon")).toBe("SPRING");
    });

    test("invalidate() removes every value, the CSRF token included, and leaves no id and no user", () =>
    {
        const built = sessionFor(storedRecord({ userId: 42, values: { "cart.coupon": "SPRING", [SessionFrameworkKeys.CSRF_TOKEN]: "token" } }));

        built.session.invalidate();

        expect(built.session.id).toBeNull();
        expect(built.session.userId).toBeNull();
        expect(built.state.holdsValues).toBe(false);
        expect(built.identity.wasInvalidated).toBe(true);
    });

    test("an invalidation cancels a user attached earlier in the same request, and a rotation it asked for", () =>
    {
        const built = sessionFor(storedRecord());

        built.session.attachUser(42);
        built.session.invalidate();

        expect(built.identity.requestedUser).toEqual({ change: "unchanged" });
        expect(built.identity.isRotationRequested).toBe(false);
        expect(built.session.userId).toBeNull();
    });

    test("invalidating a request with no stored session has nothing to delete", () =>
    {
        const built = sessionFor(null);

        built.session.invalidate();

        expect(built.identity.wasInvalidated).toBe(false);
    });
});

describe("RequestSession — revoking the user's other sessions", () =>
{
    test("revokeOthers() with no user refuses, and reaches nothing", async () =>
    {
        const built = sessionFor(storedRecord());

        await expect(built.session.revokeOthers()).rejects.toBeInstanceOf(SessionUserNotAttachedError);
        expect(built.revocations).toEqual([]);
    });

    test("it revokes the user's sessions but this one, and answers how many", async () =>
    {
        const record = storedRecord({ userId: 42 });
        const built = sessionFor(record);

        expect(await built.session.revokeOthers()).toBe(3);
        expect(built.revocations).toEqual([{ userId: 42, sparedSessionId: record.id }]);
    });

    test("it uses a user attached earlier in the same request, so signing in and signing out elsewhere is two calls", async () =>
    {
        const record = storedRecord({ userId: 7 });
        const built = sessionFor(record);

        built.session.attachUser(42);

        await built.session.revokeOthers();

        expect(built.revocations).toEqual([{ userId: 42, sparedSessionId: record.id }]);
    });

    test("on a session not stored yet, no session is spared, since none is this one", async () =>
    {
        const built = sessionFor(null);

        built.session.attachUser(42);

        await built.session.revokeOthers();

        expect(built.revocations).toEqual([{ userId: 42, sparedSessionId: null }]);
    });
});

describe("RequestSession — the CSRF token", () =>
{
    test("csrfToken() makes a token on the first call, stores it, and hands the same one back after", () =>
    {
        const built = sessionFor(null);
        const token = built.session.csrfToken();

        expect(token).toMatch(/^[A-Za-z0-9_-]{43,}$/u);
        expect(built.session.csrfToken()).toBe(token);
        expect(built.state.changedValues()).toEqual({ [SessionFrameworkKeys.CSRF_TOKEN]: token });
    });

    test("two sessions get two different tokens", () =>
    {
        expect(sessionFor(null).session.csrfToken()).not.toBe(sessionFor(null).session.csrfToken());
    });

    test("verifyCsrfToken() accepts the session's own token and nothing else", () =>
    {
        const { session } = sessionFor(null);
        const token = session.csrfToken();
        const REFUSED: readonly unknown[] = [
            `${token}x`,
            token.slice(0, -1),
            token.toUpperCase(),
            ` ${token}`,
            "",
            null,
            undefined,
            42,
            [token],
            { toString: () => token },
            new String(token),
        ];

        expect(session.verifyCsrfToken(token)).toBe(true);

        for (const candidate of REFUSED)
        {
            expect([candidate, session.verifyCsrfToken(candidate)]).toEqual([candidate, false]);
        }
    });

    test("verifyCsrfToken() compares through the timing-safe Hasher.verifyToken(), the candidate against the stored token's hash, so both sides are always one length", () =>
    {
        const { session } = sessionFor(null);
        const token = session.csrfToken();
        const verifyToken = spyOn(Hasher, "verifyToken");

        try
        {
            expect(session.verifyCsrfToken("a-guess")).toBe(false);
            expect(session.verifyCsrfToken(token)).toBe(true);
            expect(verifyToken.mock.calls).toEqual([["a-guess", Hasher.sha512(token)], [token, Hasher.sha512(token)]]);
        }
        finally
        {
            verifyToken.mockRestore();
        }
    });

    test("with no token stored, every candidate is refused, the empty string and the stored key's own name included, and none is made", () =>
    {
        const built = sessionFor(null);

        for (const candidate of ["", "anything", SessionFrameworkKeys.CSRF_TOKEN])
        {
            expect(built.session.verifyCsrfToken(candidate)).toBe(false);
        }

        expect(built.state.has(SessionFrameworkKeys.CSRF_TOKEN)).toBe(false);
    });

    test("a stored token edited to be something other than text verifies nothing, and is replaced by csrfToken()", () =>
    {
        const built = sessionFor(storedRecord(), { values: { [SessionFrameworkKeys.CSRF_TOKEN]: 42 } });

        expect(built.session.verifyCsrfToken("42")).toBe(false);
        expect(typeof built.session.csrfToken()).toBe("string");
        expect(built.session.csrfToken()).not.toBe("42");
    });

    test("signing in replaces the token, so one issued before sign-in no longer verifies", () =>
    {
        const built = sessionFor(storedRecord());
        const before = built.session.csrfToken();

        built.session.attachUser(42);

        expect(built.session.verifyCsrfToken(before)).toBe(false);
        expect(built.session.csrfToken()).not.toBe(before);
    });
});

describe("RequestSession — the device", () =>
{
    test("device reads the request's user agent", () =>
    {
        expect(sessionFor(null).session.device).toEqual({
            type: "desktop",
            browserName: "Chrome",
            browserVersion: "126.0.0.0",
            operatingSystemName: "macOS",
            operatingSystemVersion: "10.15.7",
        });
    });

    test("with no stored user agent, device is null", () =>
    {
        expect(sessionFor(null, { userAgent: null }).session.device).toBeNull();
    });

    test("it is read once and kept: the same object answers every later read", () =>
    {
        const { session } = sessionFor(null);

        expect(session.device).toBe(session.device);
    });
});
