import { describe, expect, test } from "bun:test";

import { FrameworkEvent } from "#voltis/modules/Events/FrameworkEvent";
import { SessionsRevokedEvent } from "#voltis/modules/Session/Events/SessionsRevokedEvent";
import { SessionStartedEvent } from "#voltis/modules/Session/Events/SessionStartedEvent";
import { SessionError } from "#voltis/modules/Session/Errors/SessionError";
import { SessionManager } from "#voltis/modules/Session/SessionManager";
import * as sessionBarrel from "#voltis/modules/Session/main";
import type {
    FormerSessionKey,
    RequestSession,
    SessionConfigShape,
    SessionCookieConfig,
    SessionDevice,
    SessionKey,
    SessionLockConfig,
    SessionRevocation,
    SessionRevocationScope,
    SessionSummary,
    SessionUserId,
    SessionValue,
} from "#voltis/modules/Session/main";

/**
 * `voltis/session`, the Session module's public surface: the schema
 * keys are declared with, the middleware, the manager, the events, the
 * errors, and the types application code is written against. What runs
 * a session through a request, stores it and reads its device stays off
 * it, so none of it, nor the library the device is read with, becomes
 * something an app depends on.
 */

describe("voltis/session export surface", () =>
{
    test("the runtime surface is exactly the deliberate public API: additions and leaks both fail here", () =>
    {
        expect(Object.keys(sessionBarrel).sort()).toEqual([
            "SessionClosedError",
            "SessionConfigInvalidError",
            "SessionConfigMissingError",
            "SessionDeviceType",
            "SessionError",
            "SessionInTransactionError",
            "SessionInvalidatedEvent",
            "SessionLockMiddleware",
            "SessionManager",
            "SessionMiddleware",
            "SessionNotStartedError",
            "SessionRegeneratedEvent",
            "SessionReservedKeyError",
            "SessionSchema",
            "SessionSchemaError",
            "SessionStartedEvent",
            "SessionTableMismatchError",
            "SessionTableMissingError",
            "SessionUserAttachedEvent",
            "SessionUserDetachedEvent",
            "SessionUserIdError",
            "SessionUserNotAttachedError",
            "SessionValueError",
            "SessionsRevokedEvent",
            "VerifyCsrfTokenMiddleware",
        ]);
    });

    test("the barrel re-exports the classes the framework uses: one identity, one prototype chain", () =>
    {
        expect(sessionBarrel.SessionManager).toBe(SessionManager);
        expect(sessionBarrel.SessionError).toBe(SessionError);
        expect(sessionBarrel.SessionsRevokedEvent).toBe(SessionsRevokedEvent);
        expect(new sessionBarrel.SessionStartedEvent("id", null, null, null)).toBeInstanceOf(FrameworkEvent);
        expect(new SessionStartedEvent("id", null, null, null)).toBeInstanceOf(sessionBarrel.SessionStartedEvent);
    });

    test("the types application code is written against are nameable from the barrel, and carry no runtime key", () =>
    {
        const namedTypes: readonly [
            FormerSessionKey<unknown>,
            RequestSession,
            SessionConfigShape,
            SessionCookieConfig,
            SessionDevice,
            SessionKey<unknown>,
            SessionLockConfig,
            SessionRevocation,
            SessionRevocationScope,
            SessionSummary,
            SessionUserId,
            SessionValue,
        ] | null = null;

        expect(namedTypes).toBeNull();

        for (const typeName of ["RequestSession", "SessionKey", "FormerSessionKey", "SessionSummary", "SessionDevice", "SessionValue", "SessionUserId"])
        {
            expect(typeName in sessionBarrel).toBe(false);
        }
    });

    test("nothing that runs, stores or reads a session leaks onto the barrel", () =>
    {
        for (const internalName of [
            "SessionLifecycle",
            "SessionFrameworkModule",
            "SessionCookie",
            "SessionState",
            "SessionIdentity",
            "SessionToken",
            "SessionDriverSource",
            "DatabaseSessionDriver",
            "SessionRowReader",
            "SessionValueCodec",
            "SessionConfigValidator",
            "SessionSettings",
            "UserAgentDescriber",
            "PruneExpiredSessionsJob",
            "SessionIdentifiers",
            "CsrfOriginCheck",
            "CsrfToken",
            "CsrfTokenMask",
            "CsrfTokenNames",
            "RequestOrigin",
            "Bowser",
        ])
        {
            expect([internalName, internalName in sessionBarrel]).toEqual([internalName, false]);
        }
    });
});
