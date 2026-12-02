import { afterEach, beforeEach } from "bun:test";

import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import { DatabaseManager } from "@voltis/modules/Database/DatabaseManager";
import { Clock } from "@voltis/modules/DateTime/Clock";
import { FrozenClock } from "@voltis/modules/DateTime/FrozenClock";
import { resetBoundClock } from "@voltis/modules/DateTime/Internal/GlobalClockAccessor";
import { Instant } from "@voltis/modules/DateTime/Instant";
import { resetGlobalEncryptionManager } from "@voltis/modules/Encryption/Internal/GlobalEncryptionManagerAccessor";
import { Lockbox } from "@voltis/modules/Encryption/Lockbox";
import { FrameworkEventDispatcher } from "@voltis/modules/Events/FrameworkEventDispatcher";
import type { Context, ContextOptions } from "@voltis/modules/Http/Context";
import { DEFAULT_COOKIE_MAX_BYTES } from "@voltis/modules/Http/Cookies/Config/CookieConfig";
import type { ResolvedCookieDefaults } from "@voltis/modules/Http/Cookies/Config/CookieConfig";
import { Cookie } from "@voltis/modules/Http/Cookies/Cookie";
import { CookieManager } from "@voltis/modules/Http/Cookies/CookieManager";
import { CookieSameSite } from "@voltis/modules/Http/Cookies/Enums/CookieSameSite";
import type { SessionConfigShape, SessionCookieConfig } from "@voltis/modules/Session/Config/SessionConfig";
import { SessionCookie } from "@voltis/modules/Session/Cookies/SessionCookie";
import { CsrfOriginCheck } from "@voltis/modules/Session/Csrf/CsrfOriginCheck";
import { CsrfToken } from "@voltis/modules/Session/Csrf/CsrfToken";
import { SessionUserIdType } from "@voltis/modules/Session/Enums/SessionUserIdType";
import { SessionConfigValidator } from "@voltis/modules/Session/Internal/SessionConfigValidator";
import { SessionDriverSource } from "@voltis/modules/Session/Internal/SessionDriverSource";
import { SessionFrameworkKeys } from "@voltis/modules/Session/Internal/SessionFrameworkKeys";
import { SessionRevocationReporter } from "@voltis/modules/Session/Internal/SessionRevocationReporter";
import { SessionToken } from "@voltis/modules/Session/Internal/SessionToken";
import type { StartedSession } from "@voltis/modules/Session/Internal/StartedSession";
import { StoredSessionReader } from "@voltis/modules/Session/Internal/StoredSessionReader";
import { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";
import { SessionManager } from "@voltis/modules/Session/SessionManager";
import { SessionSettings } from "@voltis/modules/Session/SessionSettings";
import type { SessionDriver } from "@voltis/modules/Session/Contracts/SessionDriver";
import type { SessionLoading } from "@voltis/modules/Session/Types/SessionLoading";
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

    /**
     * The Database module's manager, registered as a booted app registers
     * it: the session asks it whether a transaction runs around a write.
     * A `FakeDatabase`'s, for the cases that prove a write inside one is
     * refused. With none, the app has no Database module, and no
     * transaction is ever running.
     */
    readonly databaseManager?: DatabaseManager;

    /** How many sessions the in-memory store's prune deletes per chunk. Its default when omitted. */
    readonly pruneChunkSize?: number;

    /**
     * `app.url`, which the CSRF check judges a request's `Origin` header
     * against. `http://app.test` when omitted, the address the wiring's
     * own requests are sent to. `null` is an app with no `app.url`.
     */
    readonly applicationUrl?: string | null;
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
 * lifecycle runs over the in-memory store. It asks the Database module in
 * `databaseContainer` whether a transaction is running; with none there,
 * none ever is.
 */
class FixedSessionDriverSource extends SessionDriverSource
{
    public static override readonly displayName: string = "FixedSessionDriverSource";

    public constructor(settings: SessionSettings, private readonly fixedDriver: SessionDriver, databaseContainer: ServiceContainer)
    {
        super(databaseContainer, settings);
    }

    public override async driver(): Promise<SessionDriver>
    {
        return this.fixedDriver;
    }
}

/**
 * A session wired as a booted app wires it, over the in-memory driver:
 * the settings, validated as the boot validates them, the lifecycle,
 * the session cookie, the manager, and a cookie jar that really
 * encrypts. A case builds contexts and kernels from it, and seeds stored
 * sessions with `withSession()`.
 *
 * `installIsolation()` binds what the wiring reads globally, a real
 * encryption manager and a frozen clock, around every case of the
 * describe block that calls it.
 */
export class SessionTestWiring
{
    public static readonly displayName: string = "SessionTestWiring";

    /** The address the wiring's requests are sent to, and its `app.url` unless a case names another. */
    public static readonly DEFAULT_APPLICATION_URL: string = "http://app.test";

    /** The moment the clock is frozen at by `installIsolation()`. */
    public static readonly FROZEN_AT: Instant = Instant.fromIso("2026-11-16T12:00:00.000Z");

    public readonly settings: SessionSettings;

    public readonly driver: InMemorySessionDriver;

    public readonly lifecycle: SessionLifecycle;

    /** The CSRF check the lifecycle writes the token header by, for a case that builds the CSRF middleware over the same one. */
    public readonly originCheck: CsrfOriginCheck;

    /** The manager over the same store and settings, as code outside a request reaches it. */
    public readonly manager: SessionManager;

    /** What tells framework listeners of each revocation the lifecycle and the manager make. */
    public readonly revocationReporter: SessionRevocationReporter;

    /** Reads stored sessions outside a request, as another framework module does. */
    public readonly storedSessionReader: StoredSessionReader;

    public readonly cookieManager: CookieManager;

    private constructor(options: SessionTestWiringOptions)
    {
        const isProduction = options.isProduction ?? false;
        const sessionConfig = SessionTestWiring.sessionConfigOf(options);

        SessionConfigValidator.validate(sessionConfig, isProduction);

        this.settings = SessionSettings.fromConfig(sessionConfig);
        this.driver = options.pruneChunkSize === undefined
            ? new InMemorySessionDriver(this.settings.userIdType)
            : new InMemorySessionDriver(this.settings.userIdType, options.pruneChunkSize);
        this.cookieManager = SessionTestWiring.cookieManagerWith(options.cookieDefaults ?? {});

        const driverSource = new FixedSessionDriverSource(this.settings, this.driver, SessionTestWiring.databaseContainerWith(options.databaseManager ?? null));
        const frameworkEvents = options.frameworkEvents ?? FrameworkEventDispatcher.withoutDispatcher();

        this.revocationReporter = new SessionRevocationReporter(frameworkEvents);
        this.originCheck = new CsrfOriginCheck(options.applicationUrl === undefined ? SessionTestWiring.DEFAULT_APPLICATION_URL : options.applicationUrl);
        this.lifecycle = new SessionLifecycle(
            this.settings,
            driverSource,
            new SessionCookie(this.settings, isProduction),
            frameworkEvents,
            this.originCheck,
            this.revocationReporter
        );
        this.manager = new SessionManager(this.settings, driverSource, this.revocationReporter);
        this.storedSessionReader = new StoredSessionReader(this.settings, driverSource);
    }

    public static create(options: SessionTestWiringOptions = {}): SessionTestWiring
    {
        return new SessionTestWiring(options);
    }

    /**
     * The values application code stored in a session, without the
     * framework's own, whose keys begin with `$`. Signing a user in gives
     * every session a CSRF token, so a case that pins what an app's code
     * stored compares these, and pins the token with
     * `csrfTokenStoredIn()`.
     */
    public static applicationValuesOf(record: Pick<SessionRecord, "values">): Readonly<Record<string, PlainDataValue>>
    {
        return Object.fromEntries(
            Object.entries(record.values).filter(([storedKey]) => SessionFrameworkKeys.isFrameworkKey(storedKey) === false)
        );
    }

    /**
     * The CSRF token a stored session holds, as the session stores it and
     * never as a page is sent it, or `null` when the session holds none, or
     * holds something that is not shaped like one.
     */
    public static csrfTokenStoredIn(record: Pick<SessionRecord, "values">): string | null
    {
        const storedToken = record.values[SessionFrameworkKeys.CSRF_TOKEN];

        return CsrfToken.isWellFormed(storedToken) ? storedToken : null;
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
    public context(bunRequest: Request, options: Partial<ContextOptions> = {}): Context
    {
        return testContext(bunRequest, { ...options, cookieResolver: this.cookieManager, sessionBinding: this.lifecycle });
    }

    /**
     * What the request's cookie led to when its session was started, or
     * `null` when none was started for `context`. Why a request got no
     * session shows in nothing the request answers, so a case reads it
     * here, from the lifecycle's own record of the request, to pin which
     * of the reasons it took.
     */
    public loadingOf(context: Context): SessionLoading | null
    {
        const startedSessions = (this.lifecycle as unknown as { readonly startedSessions?: unknown }).startedSessions;

        if ((startedSessions instanceof WeakMap) === false)
        {
            throw new Error("SessionLifecycle no longer keeps its started sessions in startedSessions: update SessionTestWiring.loadingOf().");
        }

        return (startedSessions as WeakMap<Context, StartedSession>).get(context)?.loading ?? null;
    }

    /**
     * A request to `path`, sending `cookieHeader` when one is given and a
     * browser's user agent, addressed to `origin` when one is given and to
     * `http://app.test` otherwise.
     */
    public request(
        path: string,
        options: {
            readonly method?: string;
            readonly cookieHeader?: string;
            readonly headers?: Record<string, string>;
            readonly body?: string;
            readonly origin?: string;
        } = {}
    ): Request
    {
        return new Request(`${options.origin ?? SessionTestWiring.DEFAULT_APPLICATION_URL}${path}`, {
            method: options.method ?? "GET",
            ...(options.body === undefined ? {} : { body: options.body }),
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
            readonly createdAt?: Instant;
            readonly ipAddress?: string | null;
            readonly userAgent?: string | null;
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
            ipAddress: seed.ipAddress ?? null,
            userAgent: seed.userAgent === undefined ? DEFAULT_USER_AGENT : seed.userAgent,
            createdAt: seed.createdAt ?? now,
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
     * server never issued. `encryptedUnderName` encrypts it as the jar
     * would for a cookie of that other name, which is how a case presents
     * another cookie's value as the session's.
     */
    public async cookieHeaderFor(cookieId: string, options: { readonly encryptedUnderName?: string } = {}): Promise<string>
    {
        const encryptedName = options.encryptedUnderName ?? this.settings.cookieName;

        return `${this.settings.cookieName}=${await this.encryptedForTheWire(encryptedName, cookieId)}`;
    }

    /** Encrypts `cookieId` through the cookie jar's own flush, for a cookie named `cookieName`, and reads the value back off the `Set-Cookie` it wrote. */
    private async encryptedForTheWire(cookieName: string, cookieId: string): Promise<string>
    {
        const carrier = testContext(new Request("http://app.test/"));

        carrier.response.cookie(Cookie.create(cookieName, cookieId).encrypted());
        await this.cookieManager.flush(carrier);

        const setCookie = carrier.response.headers.getSetCookie().find((header) => header.startsWith(`${cookieName}=`));

        if (setCookie === undefined)
        {
            throw new Error("The cookie jar wrote no cookie for the ID it was given.");
        }

        return setCookie.slice(cookieName.length + 1).split(";")[0] as string;
    }

    /** A container holding `databaseManager` as the Database module registers it, or nothing when there is none. */
    private static databaseContainerWith(databaseManager: DatabaseManager | null): ServiceContainer
    {
        const container = createTestServiceContainer();

        if (databaseManager !== null)
        {
            container.registerFrameworkSingleton(
                DatabaseManager as unknown as ServiceConstructor<DatabaseManager>,
                databaseManager,
                "DatabaseManager"
            );
        }

        return container;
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
