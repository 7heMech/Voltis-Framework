import { afterEach, beforeEach } from "bun:test";

import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import type { Context } from "@voltis/modules/Http/Context";
import { DEFAULT_COOKIE_MAX_BYTES } from "@voltis/modules/Http/Cookies/Config/CookieConfig";
import type { ResolvedCookieDefaults } from "@voltis/modules/Http/Cookies/Config/CookieConfig";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import type { SessionConfigShape, SessionCookieConfig } from "@voltis/modules/Session/Config/SessionConfig";
import { SessionCookie } from "@voltis/modules/Session/Cookies/SessionCookie";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionConfigValidator } from "@voltis/modules/Session/Internal/SessionConfigValidator";
import { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";
import { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import type { SessionDriver } from "@voltis/modules/Session/Contracts/SessionDriver";
import type { SessionRecord } from "@voltis/modules/Session/Types/SessionRecord";
import type { SessionUserId } from "@voltis/modules/Session/Types/SessionUserId";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { testContext } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { InMemorySessionDriver } from "@voltis/modules/Testing/Internal/Session/InMemorySessionDriver";
import type { PlainDataValue } from "@voltis/modules/Utilities/PlainDataCodec/Types/PlainDataValue";

/** What a case may change about the wiring; everything else is the shipped default. */
export type SessionTestWiringOptions = {
    /** `session.*` settings over the defaults, the cookie's merged over its own. */
    readonly session?: Partial<Omit<SessionConfigShape, "cookie">> & { readonly cookie?: Partial<SessionCookieConfig> };

    /** Whether the app runs in production, which decides `secure: "auto"`. */
    readonly isProduction?: boolean;

    /** The cookie jar's own defaults, for cases that prove the session cookie never inherits them. */
    readonly cookieDefaults?: Partial<ResolvedCookieDefaults>;

    /** Where the session's events go. Nowhere when omitted. */
    readonly frameworkEvents?: FrameworkEventDispatcher;
};

/** A stored session a case seeded, with the cookie that names it. */
export type SeededSession = {
    readonly record: SessionRecord;

    /** The ID the cookie carries. Only a case ever sees it. */
    readonly cookieId: string;

    /** The `Cookie` header a request sends to present it, its value encrypted by the cookie jar. */
    readonly cookieHeader: string;
};

/** A user agent the wiring's requests send when a case does not choose one. */
const DEFAULT_USER_AGENT: string = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/**
 * A session driver source that hands out a driver the case built, so the
 * lifecycle runs over the in-memory store. With no Database module in
 * its container, it answers that no transaction is running.
 */
class FixedSessionDriverSource extends SessionDriverSource
{
    public static override readonly displayName: string = "FixedSessionDriverSource";

    public constructor(settings: SessionSettings, private readonly fixedDriver: SessionDriver)
    {
        super(createTestServiceContainer(), settings);
    }

    public override async driver(): Promise<SessionDriver>
    {
        return this.fixedDriver;
    }
}

/**
 * A session wired as a booted app wires it, over the in-memory driver:
 * the settings, validated as the boot validates them, the lifecycle,
 * the session cookie, and a cookie jar that really encrypts. A case
 * builds contexts and kernels from it, and seeds stored sessions with
 * `withSession()`.
 *
 * `installIsolation()` binds what the wiring reads globally, a real
 * encryption manager and a frozen clock, around every case of the
 * describe block that calls it.
 */
export class SessionTestWiring
{
    public static readonly displayName: string = "SessionTestWiring";

    /** The moment the clock is frozen at by `installIsolation()`. */
    public static readonly FROZEN_AT: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

    public readonly settings: SessionSettings;

    public readonly driver: InMemorySessionDriver;

    public readonly lifecycle: SessionLifecycle;

    public readonly cookieManager: CookieManager;

    private constructor(options: SessionTestWiringOptions)
    {
        const isProduction = options.isProduction ?? false;
        const sessionConfig = SessionTestWiring.sessionConfigOf(options);

        SessionConfigValidator.validate(sessionConfig, isProduction);

        this.settings = SessionSettings.fromConfig(sessionConfig);
        this.driver = new InMemorySessionDriver(this.settings.userIdType);
        this.cookieManager = SessionTestWiring.cookieManagerWith(options.cookieDefaults ?? {});
        this.lifecycle = new SessionLifecycle(
            this.settings,
            new FixedSessionDriverSource(this.settings, this.driver),
            new SessionCookie(this.settings, isProduction),
            options.frameworkEvents ?? FrameworkEventDispatcher.withoutDispatcher()
        );
    }

    public static create(options: SessionTestWiringOptions = {}): SessionTestWiring
    {
        return new SessionTestWiring(options);
    }

    /**
     * Binds a real encryption manager and freezes the clock at
     * `FROZEN_AT` before each case of the calling describe block, and
     * undoes both after it.
     */
    public static installIsolation(): void
    {
        beforeEach(() =>
        {
            Lockbox.bind(makeEncryptionManager());
            Clock.bind(new FrozenClock(SessionTestWiring.FROZEN_AT));
        });

        afterEach(() =>
        {
            resetBoundClock();
            resetGlobalEncryptionManager();
        });
    }

    /** What `createTestHttpKernel()` takes to run the session through its finalise step. */
    public kernelOptions(): { readonly cookieManager: CookieManager; readonly sessionBinding: SessionLifecycle }
    {
        return { cookieManager: this.cookieManager, sessionBinding: this.lifecycle };
    }

    /** A context whose `context.session` is this wiring's, for the request `bunRequest`. */
    public context(bunRequest: Request): Context
    {
        return testContext(bunRequest, { cookieResolver: this.cookieManager, sessionBinding: this.lifecycle });
    }

    /** A request to `path`, sending `cookieHeader` when one is given and a browser's user agent. */
    public request(path: string, options: { readonly method?: string; readonly cookieHeader?: string; readonly headers?: Record<string, string> } = {}): Request
    {
        return new Request(`http://app.test${path}`, {
            method: options.method ?? "GET",
            headers: {
                "User-Agent": DEFAULT_USER_AGENT,
                ...(options.cookieHeader === undefined ? {} : { "Cookie": options.cookieHeader }),
                ...(options.headers ?? {}),
            },
        });
    }

    /**
     * Stores a live session in the in-memory store, as an earlier request
     * would have, and hands back the cookie that presents it.
     */
    public async withSession(
        seed: {
            readonly userId?: SessionUserId | null;
            readonly values?: Readonly<Record<string, PlainDataValue>>;
            readonly lastActivityAt?: Instant;
            readonly expiresAt?: Instant;
        } = {}
    ): Promise<SeededSession>
    {
        const now = Clock.now();
        const issued = SessionToken.issue();
        const record: SessionRecord = {
            id: Bun.randomUUIDv7(),
            tokenHash: issued.hash,
            userId: seed.userId ?? null,
            values: seed.values ?? {},
            ipAddress: null,
            userAgent: DEFAULT_USER_AGENT,
            createdAt: now,
            lastActivityAt: seed.lastActivityAt ?? now,
            expiresAt: seed.expiresAt ?? now.plus({ milliseconds: this.settings.absoluteTimeoutMs }),
        };

        this.driver.seed(record);

        return { record: record, cookieId: issued.id, cookieHeader: await this.cookieHeaderFor(issued.id) };
    }

    /**
     * The `Cookie` header that presents `cookieId` under the session
     * cookie's name, encrypted by the cookie jar as a response would have
     * set it. Any ID can be presented, which is how a case sends one the
     * server never issued.
     */
    public async cookieHeaderFor(cookieId: string): Promise<string>
    {
        return `${this.settings.cookieName}=${await this.encryptedForTheWire(cookieId)}`;
    }

    /** Encrypts `cookieId` through the cookie jar's own flush, and reads the value back off the `Set-Cookie` it wrote. */
    private async encryptedForTheWire(cookieId: string): Promise<string>
    {
        const carrier = testContext(new Request("http://app.test/"));

        carrier.response.cookie(Cookie.create(this.settings.cookieName, cookieId).encrypted());
        await this.cookieManager.flush(carrier);

        const setCookie = carrier.response.headers.getSetCookie().find((header) => header.startsWith(`${this.settings.cookieName}=`));

        if (setCookie === undefined)
        {
            throw new Error("The cookie jar wrote no session cookie for the ID it was given.");
        }

        return setCookie.slice(this.settings.cookieName.length + 1).split(";")[0] as string;
    }

    private static sessionConfigOf(options: SessionTestWiringOptions): SessionConfigShape
    {
        const { cookie: cookieOverrides, ...sessionOverrides } = options.session ?? {};

        return {
            enabled: true,
            driver: "database",
            userIdType: SessionUserIdType.Bigint,
            ...sessionOverrides,
            cookie: { name: "user_session", ...cookieOverrides },
        };
    }

    /** A cookie jar that encrypts, with the shipped defaults unless a case asks for others. */
    private static cookieManagerWith(defaults: Partial<ResolvedCookieDefaults>): CookieManager
    {
        return new CookieManager({
            encrypt: true,
            except: new Set<string>(),
            defaults: {
                httpOnly: true,
                secure: false,
                sameSite: CookieSameSite.Lax,
                path: "/",
                domain: undefined,
                partitioned: false,
                ...defaults,
            },
            maxBytes: DEFAULT_COOKIE_MAX_BYTES,
            onOversize: "warn",
            cryptoEnabled: true,
        });
    }
}
