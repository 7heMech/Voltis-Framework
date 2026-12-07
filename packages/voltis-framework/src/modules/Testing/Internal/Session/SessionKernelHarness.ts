import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { Context } from "@voltis/modules/Http/Context";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import type { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import type { RequestAuthBinding } from "@voltis/modules/Http/Auth/Contracts/RequestAuthBinding";
import type { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { PublicFileIndex } from "@voltis/modules/Http/PublicFiles/PublicFileIndex";
import type { ReferringPagePolicy } from "@voltis/modules/Http/ReferringPagePolicy";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { RequestIdPolicy } from "@voltis/modules/Http/RequestId/RequestIdPolicy";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import type { SecurityHeaderStamper } from "@voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import type { RouteDefinitionBuilder } from "@voltis/modules/Http/Routing/RouteDefinitionBuilder";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { SessionLockMiddleware } from "@voltis/modules/Session/Middleware/SessionLockMiddleware";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { VerifyCsrfTokenMiddleware } from "@voltis/modules/Session/Middleware/VerifyCsrfTokenMiddleware";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import type { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import type { SessionTestWiringOptions } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/** What a case may give the harness beyond the wiring's own options. */
export type SessionKernelHarnessOptions = SessionTestWiringOptions & {
    /** A global CORS policy, which also puts the CORS middleware first. None when omitted. */
    readonly cors?: CorsConfig;

    /** The kernel's global exception handlers. None when omitted. */
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];

    /** The renderer `response.view()` renders through, for a route that answers with a view. */
    readonly viewRenderer?: ViewRenderer;

    /** The views mapped to error statuses, which the default exception handler renders. */
    readonly errorViews?: ErrorViewMap;

    /** The files of a `public/` folder, built, which the kernel answers ahead of routing. */
    readonly publicFileIndex?: PublicFileIndex;

    /** What stamps the security headers, the content security policy among them. */
    readonly securityHeaderStamper?: SecurityHeaderStamper;

    /** Whether the content security policy uses a nonce, so a rendered view's tags carry the request's. */
    readonly contentSecurityPolicyUsesNonce?: boolean;

    /** Whether a form may name the method its request is handled as (`http.allowMethodSpoofing`). */
    readonly allowMethodSpoofing?: boolean;

    /** What the application's referrer policy lets `context.redirect.back()` learn of the page a request came from. */
    readonly referringPagePolicy?: ReferringPagePolicy;

    /**
     * The container the kernel resolves middleware and controllers from,
     * for a suite whose modules registered their services on it. The
     * harness registers its URL generator there too, as the Http module
     * does, since another module may resolve it. A fresh container when
     * omitted.
     */
    readonly container?: ServiceContainer;

    /**
     * A session wiring already built, for a suite whose modules were given
     * its services before the harness was made. Its options then come from
     * the wiring, so a case gives none of the wiring's own beside it. A
     * wiring of the harness's own when omitted.
     */
    readonly wiring?: SessionTestWiring;

    /** The auth binding every request's context is given, as the server gives it. None when omitted. */
    readonly authBinding?: RequestAuthBinding;

    /**
     * Whether each request is given an id, made as the server makes one
     * when `http.requestId.enabled` is on, so the kernel runs it inside
     * the logger's request-id scope. No request has an id when omitted.
     */
    readonly givesRequestIds?: boolean;
};

/** What a case may say about one request it sends. */
export type SessionRequestOptions = {
    readonly method?: string;
    readonly cookieHeader?: string | null;
    readonly headers?: Record<string, string>;
    readonly body?: string;

    /**
     * The scheme and host the request is addressed to, as a client's
     * `Host` header names it to the server, such as `http://evil.test`.
     * The application's own address when omitted. The URL generator
     * stays on the application's address whichever is given.
     */
    readonly origin?: string;

    /** The request's abort broker, which a case fires to abort the request. A fresh one when omitted. */
    readonly abortBroker?: RequestAbortBroker;
};

/** A request the harness sent, with the response the kernel answered it with. */
export type SentRequest = {
    readonly context: Context;
    readonly response: Response;

    /** Every `Set-Cookie` header the response carries. */
    readonly setCookies: readonly string[];

    /** The session cookie's `Set-Cookie` header, or `null` when the response sets none. */
    readonly sessionSetCookie: string | null;
};

/**
 * An HTTP kernel with sessions wired as a booted app wires them, over
 * the in-memory store, for the session's integration tests: routes are
 * registered behind the session middleware (and, when asked, the lock),
 * and every request runs through the real kernel, finalise step and
 * cookie jar. The CSRF check, `VerifyCsrfTokenMiddleware`, is on the
 * container too, so a case puts it on a route by naming it. Each request's context builds URLs, `context.redirect`'s
 * among them, against `APPLICATION_URL`, the origin its requests are
 * sent to. `browser()` hands out a client that keeps its session cookie
 * between requests, as a browser does.
 */
export class SessionKernelHarness
{
    public static readonly displayName: string = "SessionKernelHarness";

    /** The application's URL, `app.url`, which is also the origin every request is sent to. */
    public static readonly APPLICATION_URL: string = "http://app.test";

    /** Makes the ids requests are given when the harness gives them, as the server's own policy makes them. */
    private static readonly REQUEST_IDS: RequestIdPolicy = RequestIdPolicy.standard();

    public readonly wiring: SessionTestWiring;

    public readonly router: Router = new Router();

    public readonly container: ServiceContainer;

    public readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry = new MiddlewareGlobalRegistry();

    public readonly corsRequestProcessor: CorsRequestProcessor | null;

    private builtKernel: HttpKernel | null = null;

    private builtUrlGenerator: UrlGenerator | null = null;

    private constructor(private readonly options: SessionKernelHarnessOptions)
    {
        this.wiring = options.wiring ?? SessionTestWiring.create(options);
        this.container = options.container ?? createTestServiceContainer();
        this.corsRequestProcessor = options.cors === undefined ? null : new CorsRequestProcessor();

        if (this.corsRequestProcessor !== null && options.cors !== undefined)
        {
            this.corsRequestProcessor.configureGlobalPolicy(options.cors);
            this.middlewareGlobalRegistry.registerBeforeMiddleware(new CorsMiddleware(this.corsRequestProcessor));
        }

        this.registerSessionMiddleware();
        this.registerUrlGenerator();
    }

    public static create(options: SessionKernelHarnessOptions = {}): SessionKernelHarness
    {
        if (options.wiring !== undefined && SessionKernelHarness.namesWiringOptions(options))
        {
            throw new Error(
                "SessionKernelHarness was given a session wiring and options of the wiring's own beside it: the wiring " +
                "already holds its options, so give one or the other."
            );
        }

        return new SessionKernelHarness(options);
    }

    /** Registers a route behind the session middleware, and behind the lock too when `locked` is set. */
    public route(method: string, path: string, handler: RouteHandler, options: { readonly locked?: boolean } = {}): RouteDefinitionBuilder
    {
        const builder = this.plainRoute(method, path, handler);

        return options.locked === true ? builder.middleware(SessionMiddleware, SessionLockMiddleware) : builder.middleware(SessionMiddleware);
    }

    /** Registers a route with no session middleware at all. */
    public plainRoute(method: string, path: string, handler: RouteHandler): RouteDefinitionBuilder
    {
        switch (method.toUpperCase())
        {
            case "GET":
                return this.router.get(path, handler);
            case "POST":
                return this.router.post(path, handler);
            case "PUT":
                return this.router.put(path, handler);
            case "PATCH":
                return this.router.patch(path, handler);
            case "DELETE":
                return this.router.delete(path, handler);
            default:
                throw new Error(`The harness registers no route for the method ${method}.`);
        }
    }

    /** The kernel the harness runs requests through, built once its routes are registered. */
    public kernel(): HttpKernel
    {
        if (this.builtKernel === null)
        {
            this.router.compile(this.container);
            this.builtKernel = createTestHttpKernel(this.router, this.middlewareGlobalRegistry, this.corsRequestProcessor, {
                serviceContainer: this.container,
                cookieManager: this.wiring.cookieManager,
                sessionBinding: this.wiring.lifecycle,
                exceptionHandlers: this.options.exceptionHandlers ?? [],
                urlGenerator: this.urlGeneratorOverRouter(),
                ...(this.options.viewRenderer === undefined ? {} : { viewRenderer: this.options.viewRenderer }),
                ...(this.options.errorViews === undefined ? {} : { errorViews: this.options.errorViews }),
                ...(this.options.publicFileIndex === undefined ? {} : { publicFileIndex: this.options.publicFileIndex }),
                ...(this.options.securityHeaderStamper === undefined
                    ? {}
                    : { securityHeaderStamper: this.options.securityHeaderStamper }),
            });
        }

        return this.builtKernel;
    }

    /**
     * The `Cookie` header that presents the session cookie `sent` set,
     * as a client sends it back. Fails loud when `sent` set none.
     */
    public static cookieHeaderOf(sent: SentRequest): string
    {
        const sessionCookie = sent.sessionSetCookie?.split(";")[0] ?? "";

        if (sessionCookie === "")
        {
            throw new Error("The answer set no session cookie.");
        }

        return sessionCookie;
    }

    /** The URL generator every request's context builds URLs with, over the harness's compiled routes. */
    private urlGenerator(): UrlGenerator
    {
        this.kernel();

        return this.urlGeneratorOverRouter();
    }

    /** The URL generator over this harness's routes, built once; the router must be compiled first. */
    private urlGeneratorOverRouter(): UrlGenerator
    {
        if (this.builtUrlGenerator === null)
        {
            this.builtUrlGenerator = new UrlGenerator(
                this.router.namedRouteRegistry(),
                this.router.controllerActionRouteIndex(),
                new RouteUrlMaterialiser(),
                new UrlSigner(makeEncryptionManager()),
                () => SessionKernelHarness.APPLICATION_URL
            );
        }

        return this.builtUrlGenerator;
    }

    /** Sends one request through the kernel and hands back what it answered. */
    public async send(path: string, options: SessionRequestOptions = {}): Promise<SentRequest>
    {
        const bunRequest = this.wiring.request(path, {
            method: options.method ?? "GET",
            ...(options.cookieHeader === undefined || options.cookieHeader === null ? {} : { cookieHeader: options.cookieHeader }),
            headers: options.headers ?? {},
            ...(options.body === undefined ? {} : { body: options.body }),
            ...(options.origin === undefined ? {} : { origin: options.origin }),
        });
        const kernel = this.kernel();
        const context = this.wiring.context(bunRequest, {
            abortBroker: options.abortBroker ?? RequestAbortBroker.standalone(),
            urlGenerator: this.urlGenerator(),
            ...(this.options.authBinding === undefined ? {} : { authBinding: this.options.authBinding }),
            ...(this.options.viewRenderer === undefined ? {} : { viewRenderer: this.options.viewRenderer }),
            ...(this.options.contentSecurityPolicyUsesNonce === undefined
                ? {}
                : { contentSecurityPolicyUsesNonce: this.options.contentSecurityPolicyUsesNonce }),
            ...(this.options.allowMethodSpoofing === undefined ? {} : { allowMethodSpoofing: this.options.allowMethodSpoofing }),
            ...(this.options.referringPagePolicy === undefined ? {} : { referringPagePolicy: this.options.referringPagePolicy }),
            ...(this.options.givesRequestIds === true ? { requestId: SessionKernelHarness.REQUEST_IDS.newRequestId() } : {}),
        });
        const response = await kernel.handle(context);
        const setCookies = response.headers.getSetCookie();
        const cookiePrefix = `${this.wiring.settings.cookieName}=`;

        return {
            context: context,
            response: response,
            setCookies: setCookies,
            sessionSetCookie: setCookies.find((setCookie) => setCookie.startsWith(cookiePrefix)) ?? null,
        };
    }

    /**
     * Whether `options` names any of the session wiring's own options,
     * which a harness given a wiring takes from that wiring instead.
     */
    private static namesWiringOptions(options: SessionKernelHarnessOptions): boolean
    {
        const wiringOptionNames = ["session", "isProduction", "cookieDefaults", "frameworkEvents", "databaseManager", "pruneChunkSize", "applicationUrl"];

        return wiringOptionNames.some((optionName) => Object.hasOwn(options, optionName));
    }

    /**
     * Puts the session middleware, the lock and the CSRF check on the
     * container, each unless a suite's modules already registered it
     * there over the same wiring.
     */
    private registerSessionMiddleware(): void
    {
        const sessionMiddlewareToken = SessionMiddleware as unknown as ServiceConstructor<SessionMiddleware>;
        const sessionLockMiddlewareToken = SessionLockMiddleware as unknown as ServiceConstructor<SessionLockMiddleware>;
        const csrfMiddlewareToken = VerifyCsrfTokenMiddleware as unknown as ServiceConstructor<VerifyCsrfTokenMiddleware>;

        if (this.container.has(sessionMiddlewareToken) === false)
        {
            this.container.registerFrameworkSingleton(sessionMiddlewareToken, new SessionMiddleware(this.wiring.lifecycle), "SessionMiddleware");
        }

        if (this.container.has(sessionLockMiddlewareToken) === false)
        {
            this.container.registerFrameworkSingleton(sessionLockMiddlewareToken, new SessionLockMiddleware(this.wiring.lifecycle), "SessionLockMiddleware");
        }

        if (this.container.has(csrfMiddlewareToken) === false)
        {
            this.container.registerFrameworkSingleton(
                csrfMiddlewareToken,
                new VerifyCsrfTokenMiddleware(this.wiring.originCheck, this.wiring.settings),
                "VerifyCsrfTokenMiddleware"
            );
        }
    }

    /**
     * Registers the URL generator on the container under the type name
     * the Http module registers it under, built when it is first
     * resolved, so the routes a case registers before then are in it.
     */
    private registerUrlGenerator(): void
    {
        const urlGeneratorToken = UrlGenerator as unknown as ServiceConstructor<UrlGenerator>;

        if (this.container.has(urlGeneratorToken))
        {
            return;
        }

        this.container.registerFrameworkSingletonFactory(urlGeneratorToken, () => this.urlGenerator(), "UrlGenerator");
    }

    /** A client that keeps the session cookie a response sets, and sends it with each later request. */
    public browser(): SessionBrowser
    {
        return new SessionBrowser(this, this.wiring.settings.cookieName);
    }
}
