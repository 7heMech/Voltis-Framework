import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { Context } from "@voltis/modules/Http/Context";
import { CorsMiddleware } from "@voltis/modules/Http/Cors/CorsMiddleware";
import { CorsRequestProcessor } from "@voltis/modules/Http/Cors/CorsRequestProcessor";
import type { CorsConfig } from "@voltis/modules/Http/Cors/Types/CorsConfig";
import type { ExceptionHandlerMapping } from "@voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import type { HttpKernel } from "@voltis/modules/Http/HttpKernel";
import { MiddlewareGlobalRegistry } from "@voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import { Router } from "@voltis/modules/Http/Routing/Router";
import { RouteUrlMaterialiser } from "@voltis/modules/Http/Routing/RouteUrlMaterialiser";
import type { RouteDefinitionBuilder } from "@voltis/modules/Http/Routing/RouteDefinitionBuilder";
import type { RouteHandler } from "@voltis/modules/Http/Routing/Types/RouteHandler";
import { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { UrlSigner } from "@voltis/modules/Http/Url/UrlSigner";
import { SessionLockMiddleware } from "@voltis/modules/Session/Middleware/SessionLockMiddleware";
import { SessionMiddleware } from "@voltis/modules/Session/Middleware/SessionMiddleware";
import { createTestServiceContainer } from "@voltis/modules/Testing/Internal/Container/TestContainerHelpers";
import { makeEncryptionManager } from "@voltis/modules/Testing/Internal/Encryption/EncryptionTestHelpers";
import { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import { createTestHttpKernel } from "@voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { SessionTestWiring } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";
import type { SessionTestWiringOptions } from "@voltis/modules/Testing/Internal/Session/SessionTestWiring";

/** What a case may give the harness beyond the wiring's own options. */
export type SessionKernelHarnessOptions = SessionTestWiringOptions & {
    /** A global CORS policy, which also puts the CORS middleware first. None when omitted. */
    readonly cors?: CorsConfig;

    /** The kernel's global exception handlers. None when omitted. */
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
};

/** What a case may say about one request it sends. */
export type SessionRequestOptions = {
    readonly method?: string;
    readonly cookieHeader?: string | null;
    readonly headers?: Record<string, string>;
    readonly body?: string;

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
 * cookie jar. Each request's context builds URLs, `context.redirect`'s
 * among them, against `APPLICATION_URL`, the origin its requests are
 * sent to. `browser()` hands out a client that keeps its session cookie
 * between requests, as a browser does.
 */
export class SessionKernelHarness
{
    public static readonly displayName: string = "SessionKernelHarness";

    /** The application's URL, `app.url`, which is also the origin every request is sent to. */
    public static readonly APPLICATION_URL: string = "http://app.test";

    public readonly wiring: SessionTestWiring;

    public readonly router: Router = new Router();

    public readonly container: ServiceContainer = createTestServiceContainer();

    public readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry = new MiddlewareGlobalRegistry();

    public readonly corsRequestProcessor: CorsRequestProcessor | null;

    private builtKernel: HttpKernel | null = null;

    private builtUrlGenerator: UrlGenerator | null = null;

    private constructor(private readonly options: SessionKernelHarnessOptions)
    {
        this.wiring = SessionTestWiring.create(options);
        this.corsRequestProcessor = options.cors === undefined ? null : new CorsRequestProcessor();

        if (this.corsRequestProcessor !== null && options.cors !== undefined)
        {
            this.corsRequestProcessor.configureGlobalPolicy(options.cors);
            this.middlewareGlobalRegistry.registerBeforeMiddleware(new CorsMiddleware(this.corsRequestProcessor));
        }

        this.container.registerFrameworkSingleton(
            SessionMiddleware as unknown as ServiceConstructor<SessionMiddleware>,
            new SessionMiddleware(this.wiring.lifecycle),
            "SessionMiddleware"
        );
        this.container.registerFrameworkSingleton(
            SessionLockMiddleware as unknown as ServiceConstructor<SessionLockMiddleware>,
            new SessionLockMiddleware(this.wiring.lifecycle),
            "SessionLockMiddleware"
        );
    }

    public static create(options: SessionKernelHarnessOptions = {}): SessionKernelHarness
    {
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
            });
        }

        return this.builtKernel;
    }

    /** The URL generator every request's context builds URLs with, over the harness's compiled routes. */
    private urlGenerator(): UrlGenerator
    {
        if (this.builtUrlGenerator === null)
        {
            this.kernel();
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
        });
        const kernel = this.kernel();
        const context = this.wiring.context(bunRequest, {
            abortBroker: options.abortBroker ?? RequestAbortBroker.standalone(),
            urlGenerator: this.urlGenerator(),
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

    /** A client that keeps the session cookie a response sets, and sends it with each later request. */
    public browser(): SessionBrowser
    {
        return new SessionBrowser(this, this.wiring.settings.cookieName);
    }
}
