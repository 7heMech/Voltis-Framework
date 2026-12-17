import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import type { RequestScopedInstanceStore } from "#voltis/modules/Container/Lifetime/RequestScopedInstanceStore";
import { ScopeOutcomeRecorder } from "#voltis/modules/Container/Lifetime/ScopeOutcomeRecorder";
import { RequestScope } from "#voltis/modules/Container/RequestScope/RequestScope";
import { RequestScopeChannel } from "#voltis/modules/Container/RequestScope/RequestScopeFrame";
import { Clock } from "#voltis/modules/DateTime/Clock";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { Context } from "#voltis/modules/Http/Context";
import { ControllerActionInvoker } from "#voltis/modules/Http/Controllers/ControllerActionInvoker";
import { isControllerActionReference } from "#voltis/modules/Http/Controllers/ControllerActionReference";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import { DefaultExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/DefaultExceptionHandler";
import { FallbackExceptionHandler } from "#voltis/modules/Http/ExceptionHandling/FallbackExceptionHandler";
import type { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import type { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import type { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { PublicFileIndex } from "#voltis/modules/Http/PublicFiles/PublicFileIndex";
import { PublicFileResponder } from "#voltis/modules/Http/PublicFiles/PublicFileResponder";
import type { ServablePublicFile } from "#voltis/modules/Http/PublicFiles/Types/ServablePublicFile";
import { GlobalExceptionResolver } from "#voltis/modules/Http/ExceptionHandling/GlobalExceptionResolver";
import { RequestAbortClassifier } from "#voltis/modules/Http/ExceptionHandling/RequestAbortClassifier";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { NotAcceptableException } from "#voltis/modules/Http/Exceptions/NotAcceptableException";
import { ConflictingForwardedHeadersException } from "#voltis/modules/Http/Exceptions/ConflictingForwardedHeadersException";
import { UntrustedHostException } from "#voltis/modules/Http/Exceptions/UntrustedHostException";
import type { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { HttpResponse } from "#voltis/modules/Http/HttpResponse";
import { MiddlewareResolver } from "#voltis/modules/Http/Middleware/MiddlewareResolver";
import { MiddlewareRunner } from "#voltis/modules/Http/Middleware/MiddlewareRunner";
import { MiddlewareStackBuilder } from "#voltis/modules/Http/Middleware/MiddlewareStackBuilder";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type {
    InputTransform,
    InputTransformReference,
    InputTransformRunner,
} from "#voltis/modules/Http/Inputs/Transforms/InputTransform";
import { InputTransformGlobalRegistry } from "#voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { InputTransformResolver } from "#voltis/modules/Http/Inputs/Transforms/InputTransformResolver";
import { InputTransformStackBuilder } from "#voltis/modules/Http/Inputs/Transforms/InputTransformStackBuilder";
import { AlreadyReportedError } from "#voltis/modules/ExceptionHandling/AlreadyReportedError";
import { log } from "#voltis/modules/Logging/Helpers/log";
import { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import { Router } from "#voltis/modules/Http/Routing/Router";
import type { RouteHandlerInvoker, RouteResolveResult } from "#voltis/modules/Http/Routing/Router";
import type { RouteHandler, RoutePlainHandler } from "#voltis/modules/Http/Routing/Types/RouteHandler";
import { PlainHandlerInvoker } from "#voltis/modules/Http/Routing/PlainHandlerInvoker";
import { asResolvedMiddlewareIdentity } from "#voltis/modules/Http/Routing/Helpers/asResolvedMiddlewareIdentity";
import { RequestBodyLimitGuard } from "#voltis/modules/Http/RequestBodyLimitGuard";
import { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import { CacheHeaderGuard } from "#voltis/modules/Http/Headers/CacheHeaderGuard";
import { DateHeaderValueCache } from "#voltis/modules/Http/Headers/DateHeaderValueCache";
import type { RequestSessionBinding } from "#voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import type { RequestEnding } from "#voltis/modules/Http/Session/Types/RequestEnding";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";

export type HttpKernelOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    // The application-wide input-transform registry. Omitted by headless/test
    // kernels (no transforms declared); the real server always supplies the one
    // collected from the HTTP kernel definition's `inputTransforms` field.
    readonly inputTransformGlobalRegistry?: InputTransformGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
    readonly trustedProxyResolver: ForwardedHeaderResolver;
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    // The global `http.maxBodySize` in bytes. `null` / omitted disables
    // the framework-layer cap (headless/test kernels); the real server
    // always supplies the validated config value.
    readonly globalMaxBodySize?: number | null;
    // Encrypts / signs queued cookies and flushes them onto the response at
    // finalisation. Omitted by headless/test kernels, which fall back to the
    // no-crypto plaintext manager; the real server supplies the configured one.
    readonly cookieManager?: CookieManager;
    // Stamps the default security response headers at finalisation. Omitted
    // by headless/test kernels, which fall back to the default policy —
    // secure defaults stamp everywhere, mirroring a zero-config production
    // boot; the real server supplies the configured one.
    readonly securityHeaderStamper?: SecurityHeaderStamper;
    // Saves each request's session and queues its cookie at finalisation.
    // Omitted by headless/test kernels, which then serve requests without
    // sessions; the real server supplies the Session module's, the same one
    // each request's Context reads `context.session` through.
    readonly sessionBinding?: RequestSessionBinding;
    // The files of the application's `public/` folder, which the kernel
    // serves ahead of routing. The server builds it as it starts. Omitted
    // by headless/test kernels, which then serve no public file.
    readonly publicFileIndex?: PublicFileIndex;
    // What the default exception handler renders HTML error pages with:
    // the application's view renderer, the views it mapped to error
    // statuses, and what an error view's link helpers build URLs with.
    // Omitted by headless/test kernels, which then render the built-in
    // page through a renderer of the handler's own.
    readonly viewRenderer?: ViewRenderer;
    readonly errorViews?: ErrorViewMap;
    readonly urlGenerator?: UrlGenerator;
    // Where a request's id is shown to the client (the `http.requestId`
    // block): the `X-Request-Id` response header this kernel stamps, and
    // the error responses its default handler renders. Omitted by
    // headless/test kernels, which then use the standard policy: a request
    // that has an id has it shown in both places.
    readonly requestIdPolicy?: RequestIdPolicy;
};

/**
 * Voltis's HTTP **runtime kernel** — dispatches every request through
 * middleware, controllers, and the exception-handling pipeline. This is the
 * authoritative class for the HTTP channel; framework code instantiates one
 * `HttpKernel` per `ServerManager` during boot.
 *
 * Framework-internal naming note (collision with userland)
 * --------------------------------------------------------
 * Userland scaffolds a class also called `HttpKernel` in
 * `bootstrap/HttpKernel.ts` — but it extends `HttpKernelDefinition` and is a
 * declarative configuration container, not the runtime kernel. The two
 * classes live in separate module namespaces and never need to be imported
 * by the same userland file (userland imports `HttpKernelDefinition` in the
 * kernel file and its own `HttpKernel` in `App.ts`; it never reaches for
 * this runtime class directly).
 *
 * If framework-internal code ever does need to reference both classes in the
 * same file (e.g. an integration harness that constructs the runtime kernel
 * and a userland-shaped fixture side by side), use this aliasing convention
 * to disambiguate at the import site:
 *
 *   import { HttpKernel } from "#voltis/modules/Http/HttpKernel";  // runtime kernel
 *   import { HttpKernel as BootstrapHttpKernel } from "...";       // userland kernel
 *
 * The runtime class keeps the unaliased name; the userland fixture is
 * aliased as `BootstrapHttpKernel`. This is purely a contributor-facing
 * convention — userland code does not see this and does not need to follow it.
 */
export class HttpKernel
{
    private readonly router: Router;
    private readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    private readonly middlewareRunner: MiddlewareRunner;
    private readonly middlewareStackBuilder: MiddlewareStackBuilder;
    private readonly inputTransformGlobalRegistry: InputTransformGlobalRegistry;
    private readonly inputTransformStackBuilder: InputTransformStackBuilder;
    private readonly inputTransformResolver: InputTransformResolver;
    private readonly corsRequestProcessor: CorsRequestProcessor | null;
    private readonly serviceContainer: ServiceContainer;
    private readonly trustedProxyResolver: ForwardedHeaderResolver;
    private readonly controllerActionInvoker: ControllerActionInvoker;
    private readonly plainHandlerInvoker: PlainHandlerInvoker;
    private readonly exceptionHandler: FallbackExceptionHandler;
    private readonly globalExceptionResolver: GlobalExceptionResolver;
    private readonly requestBodyLimitGuard: RequestBodyLimitGuard;
    private readonly globalMaxBodySize: number | null;
    private readonly cookieManager: CookieManager;
    private readonly securityHeaderStamper: SecurityHeaderStamper;
    private readonly requestIdPolicy: RequestIdPolicy;
    private readonly sessionBinding: RequestSessionBinding | null;
    private readonly cacheHeaderGuard: CacheHeaderGuard;
    private readonly dateHeaderValueCache: DateHeaderValueCache;
    private readonly publicFileIndex: PublicFileIndex;
    private readonly publicFileResponder: PublicFileResponder;
    // Asked, for each response, where a running Vite development server
    // is. Null on a kernel with no view renderer, which has none.
    private readonly viewRenderer: ViewRenderer | null;

    public constructor(options: HttpKernelOptions)
    {
        this.router = options.router;
        this.middlewareGlobalRegistry = options.middlewareGlobalRegistry;
        this.middlewareRunner = new MiddlewareRunner(new MiddlewareResolver(options.serviceContainer));
        this.middlewareStackBuilder = new MiddlewareStackBuilder();
        this.inputTransformGlobalRegistry = options.inputTransformGlobalRegistry ?? new InputTransformGlobalRegistry();
        this.inputTransformStackBuilder = new InputTransformStackBuilder();
        this.inputTransformResolver = new InputTransformResolver(options.serviceContainer);
        this.corsRequestProcessor = options.corsRequestProcessor;
        this.serviceContainer = options.serviceContainer;
        this.trustedProxyResolver = options.trustedProxyResolver;
        this.controllerActionInvoker = new ControllerActionInvoker(this.serviceContainer);
        this.plainHandlerInvoker = new PlainHandlerInvoker();
        this.securityHeaderStamper = options.securityHeaderStamper ?? SecurityHeaderStamper.withDefaultPolicy();
        this.requestIdPolicy = options.requestIdPolicy ?? RequestIdPolicy.standard();
        this.exceptionHandler = new DefaultExceptionHandler({
            viewRenderer: options.viewRenderer,
            errorViews: options.errorViews,
            urlGenerator: options.urlGenerator,
            contentSecurityPolicyUsesNonce: this.securityHeaderStamper.policyUsesNonce,
            showsRequestIdOnErrorResponses: this.requestIdPolicy.showsIdOnErrorResponses,
        });
        this.globalExceptionResolver = new GlobalExceptionResolver(
            this.serviceContainer,
            options.exceptionHandlers ?? []
        );
        this.requestBodyLimitGuard = new RequestBodyLimitGuard();
        this.globalMaxBodySize = options.globalMaxBodySize ?? null;
        this.cookieManager = options.cookieManager ?? CookieManager.plaintext();
        this.sessionBinding = options.sessionBinding ?? null;
        this.cacheHeaderGuard = new CacheHeaderGuard();
        this.dateHeaderValueCache = new DateHeaderValueCache();
        this.publicFileIndex = options.publicFileIndex ?? PublicFileIndex.empty();
        this.publicFileResponder = new PublicFileResponder();
        this.viewRenderer = options.viewRenderer ?? null;
    }

    /**
     * Handle one request: create its per-request store, open the ambient
     * request scope around the whole dispatch, and hand back the final
     * native response. Everything downstream — middleware, input
     * transforms, route handlers, every exception layer, response
     * finalisation — runs inside the frame, so request-scoped facades
     * and `RequestScope.currentFrame()` observe this request's store and
     * `Context` without either being threaded by parameter. A streamed
     * response extends the scope past this method's return: its producer
     * runs inside the same frame and the store stays live until the
     * stream settles (see {@link settleRequestScope}). The request's
     * outcome recorder rides beside the store, so the store is disposed
     * with how the request actually ended.
     *
     * All of that runs inside the logger's request frame, so every
     * record logged for the request carries the request's id, when it
     * has one, and the ids of the user it acts as: the handler's, each
     * exception layer's, and those written while the response is
     * finalised.
     */
    public async handle(context: Context): Promise<Response>
    {
        return await log().runWithRequestId(context.request.id, () => this.handleWithinRequestScope(context));
    }

    private async handleWithinRequestScope(context: Context): Promise<Response>
    {
        const requestScopedInstanceStore = this.serviceContainer.createRequestScopedInstanceStore();
        const scopeOutcomeRecorder = new ScopeOutcomeRecorder();

        return await RequestScope.run(
            {
                requestScopedInstanceStore: requestScopedInstanceStore,
                channel: RequestScopeChannel.HTTP,
                channelContext: context,
                parentFrame: null,
            },
            () => this.dispatchWithinRequestScope(context, requestScopedInstanceStore, scopeOutcomeRecorder)
        );
    }

    /**
     * The body of {@link handle}, running inside the request-scope
     * frame. The `finally` ends the scope's validity at the right
     * moment for the response kind: buffered responses dispose the
     * store immediately, while a response leaving with a pending
     * streamed body hands disposal to the stream's settlement so its
     * producer keeps a live scope (see {@link settleRequestScope}).
     * Once the store IS disposed, the frame lives on in any async work
     * that outlives the scope, where the disposed store makes
     * request-scoped reads fail loud rather than silently span
     * invocations.
     */
    private async dispatchWithinRequestScope(
        context: Context,
        requestScopedInstanceStore: RequestScopedInstanceStore,
        scopeOutcomeRecorder: ScopeOutcomeRecorder
    ): Promise<Response>
    {
        try
        {
            // A request already known-dead at dispatch (the client vanished
            // between accept and dispatch, surfacing as a pre-aborted
            // signal) is answered without running the forwarded-header
            // policy, routing, middleware, or the handler — nobody can
            // receive the response. Best-effort, not a guarantee: a
            // disconnect can always race dispatch; mid-flight disconnects
            // surface via request.signal and the abort-aware catch below.
            if (context.request.signal.aborted === true)
            {
                scopeOutcomeRecorder.recordFailure(RequestAbortClassifier.abortFailureReason(context.request.signal));
                log().channel("HTTP").debug(
                    "Request already aborted at dispatch — skipping handler work.",
                    { method: context.request.method, path: context.request.path }
                );

                context.response.empty(HttpStatus.INTERNAL_SERVER_ERROR);
                return await this.finaliseResponse(context, null, "failed", scopeOutcomeRecorder);
            }

            this.enforceForwardedRequestPolicy(context);

            // A file of the application's public folder is answered ahead of
            // routing, so it wins over a route of the same path.
            const publicFile = await this.findServablePublicFile(context);

            if (publicFile !== null)
            {
                return await this.dispatchPublicFile(context, publicFile, requestScopedInstanceStore, scopeOutcomeRecorder);
            }

            const routeResolveResult = this.router.resolve(context);

            // A request that found neither a file nor a route of its own
            // path, which the fallback route may still answer, may have the
            // index walk the folder again, at most once a second, so a file
            // added while the server runs is served without a restart. The
            // index decides: it walks again only when it was built with
            // `refreshesOnMiss`, which SystemKernel sets when `app.environment`
            // is `development`, and otherwise refreshAfterMiss() returns false.
            const matchedNoRouteOfItsPath = routeResolveResult.status === "not-found"
                || (routeResolveResult.status === "matched" && routeResolveResult.handle.isFallback);

            const walkedThePublicFolderAgain = matchedNoRouteOfItsPath
                && this.isPublicFileRequest(context)
                && this.publicFileIndex.refreshAfterMiss();

            if (walkedThePublicFolderAgain)
            {
                const addedPublicFile = await this.findServablePublicFile(context);

                if (addedPublicFile !== null)
                {
                    return await this.dispatchPublicFile(context, addedPublicFile, requestScopedInstanceStore, scopeOutcomeRecorder);
                }
            }

            if (this.corsRequestProcessor !== null)
            {
                this.corsRequestProcessor.prepareRequestState(context, this.router, routeResolveResult);
            }

            if (routeResolveResult.status === "matched")
            {
                // Stash the route's security-headers metadata on the context
                // FIRST — the resolve result is local to this method, and the
                // finalisation stamp needs the `.withoutSecurityHeaders()`
                // opt-out on every exit path, error renders included. The
                // body-size gate below throws synchronously (the
                // Content-Length pre-check), so recording the state after it
                // would stamp the full default set onto that 413 even though
                // the route opted out.
                this.securityHeaderStamper.prepareRequestState(
                    context,
                    routeResolveResult.handle.definition.metadata.securityHeaders
                );

                this.cacheHeaderGuard.noteMatchedRoute(
                    context,
                    routeResolveResult.handle.definition.method,
                    routeResolveResult.handle.definition.path
                );

                // Recorded before any middleware runs, since a middleware
                // of the web group reads which middleware the route's own
                // stack holds.
                const matchedRouteDefinition = routeResolveResult.handle.definition;

                context.recordMatchedRouteMiddleware(
                    () => this.router.middlewareThatRunsFor(matchedRouteDefinition, this.middlewareGlobalRegistry)
                );

                this.enforceBodySizeLimit(
                    context,
                    routeResolveResult.handle.definition.metadata.bodyLimit.maxBytes
                );
            }

            const routeExclusions = routeResolveResult.status === "matched"
                ? routeResolveResult.handle.definition.metadata.middleware.excluded.map(asResolvedMiddlewareIdentity)
                : [];

            const globalMiddlewareStack = this.middlewareStackBuilder.buildGlobalMiddlewareStack(
                this.middlewareGlobalRegistry,
                routeExclusions
            );

            // Compose the active input transforms and arm the request with them
            // before any middleware or handler reads the body. Resolution is
            // eager (and cheap — transforms are cached singletons); the composed
            // runner itself runs lazily, at body-parse time. A matched route's
            // `.withoutInputTransform(...)` exclusions are removed here; an
            // unmatched route passes none (its body is not typically read, and
            // the full global list is the correct default).
            const routeTransformExclusions = routeResolveResult.status === "matched"
                ? routeResolveResult.handle.definition.metadata.inputTransforms.excluded
                : [];
            await this.applyInputTransforms(context, routeTransformExclusions);

            // The middleware runner now returns the HttpResponse produced at the end of
            // the chain, so we can simply await the result. For matched routes the
            // response comes from the route handler (via executeMatchedRoute); for
            // non-matched routes we mutate `context.response` directly and return it.
            // The request's store rides along so middleware constructor injection
            // shares the same per-request instances as the handler and exception
            // layers.
            const finalResponse = await this.middlewareRunner.run(context, globalMiddlewareStack, async () => {

                if (routeResolveResult.status === "matched")
                {
                    this.enforceProducesGate(context, routeResolveResult.handle.definition.metadata.produces);

                    const routeResponse = await this.router.executeMatchedRoute(
                        context,
                        routeResolveResult.handle,
                        this.createRouteHandlerInvoker(requestScopedInstanceStore, scopeOutcomeRecorder),
                        requestScopedInstanceStore
                    );

                    // The fallback answers a path only for a request that
                    // asks for an HTML page; any other request for the same
                    // path gets the 404, which varies on Accept too. So
                    // what the URL answers depends on that header, and a
                    // cache is told so.
                    return routeResolveResult.handle.isFallback ? routeResponse.vary("Accept") : routeResponse;
                }

                this.applyNonMatchedRouteResult(context, routeResolveResult);
                return context.response;
            }, requestScopedInstanceStore);

            return await this.finaliseResponse(context, finalResponse, "completed", scopeOutcomeRecorder);
        }
        catch (error)
        {
            // Capture any security-family header values already written to
            // the response BEFORE the reset wipes the Headers instance —
            // the finalisation stamp restores them set-if-absent, so a
            // handler that tightened a header (e.g. a stricter CSP) never
            // downgrades to the configured policy on its own error render.
            this.securityHeaderStamper.preserveSecurityHeadersBeforeReset(context, context.response);
            context.response.reset();

            const errorWasAlreadyReported = error instanceof AlreadyReportedError;
            const originalError = errorWasAlreadyReported ? error.original : error;

            // A handler that unwound because its request signal fired — the
            // client disconnected, or the server is draining for shutdown —
            // is not an application failure: the layered handler dispatch is
            // skipped and the event is recorded at debug level rather than
            // as a noisy error-level 500. The two causes share the quiet
            // path but differ in who is still listening: a drained request's
            // socket is live, so the caller gets the same 503 + Retry-After
            // the drain guard gives new arrivals (retryable against the
            // replacement instance — a bare 500 would read as an app bug no
            // sane retry policy retries); a disconnected client left nobody
            // to read anything, so that placeholder stays an empty 500.
            // Connection teardown is not signalled here — the framework
            // never sets hop-by-hop headers; the server's drain guard owns
            // ending the connection.
            if (RequestAbortClassifier.isRequestAbortError(originalError, context.request.signal))
            {
                scopeOutcomeRecorder.recordFailure(RequestAbortClassifier.abortFailureReason(context.request.signal));

                if (RequestAbortClassifier.isServerShutdownAbort(context.request.signal))
                {
                    log().channel("HTTP").debug(
                        "Server shutting down mid-request — handler unwound; answering 503 and suppressing error dispatch.",
                        { method: context.request.method, path: context.request.path }
                    );

                    context.response.empty(HttpStatus.SERVICE_UNAVAILABLE).setHeader("Retry-After", "1");

                    // Re-DERIVED from the per-request CORS state on the
                    // context, not preserved from the response: the CORS
                    // after-phase only runs after a successful next(), so a
                    // handler that unwound mid-dispatch never had the
                    // headers applied (and reset() wipes any an
                    // after-middleware did set). Without
                    // Access-Control-Allow-Origin a cross-origin caller's
                    // fetch() rejects opaquely and its retry-on-503 logic
                    // never sees the status.
                    if (this.corsRequestProcessor !== null)
                    {
                        this.corsRequestProcessor.reapplyCorsHeadersAfterError(context);
                    }

                    return await this.finaliseResponse(context, null, "failed", scopeOutcomeRecorder);
                }

                log().channel("HTTP").debug(
                    "Client disconnected mid-request — handler unwound; suppressing error dispatch.",
                    { method: context.request.method, path: context.request.path }
                );

                context.response.empty(HttpStatus.INTERNAL_SERVER_ERROR);
                return await this.finaliseResponse(context, null, "failed", scopeOutcomeRecorder);
            }

            scopeOutcomeRecorder.recordFailure("threw");

            try
            {
                // Layer 2 — userland global exception handlers. Sits between the
                // per-controller layer (already run inside ControllerActionInvoker)
                // and the framework default below. If a global handler renders a
                // response we use it directly; otherwise we update the
                // already-reported state and fall through.
                const globalResolution = await this.globalExceptionResolver.resolveAndRun(
                    originalError,
                    context,
                    requestScopedInstanceStore,
                    errorWasAlreadyReported
                );

                if (globalResolution.response === null)
                {
                    // Layer 3 — framework default. Always runs when no upstream
                    // layer produced a response. Reports only when reporting has
                    // not already happened, preserving the single-log-entry rule.
                    if (!globalResolution.reported)
                    {
                        this.exceptionHandler.report(originalError, context);
                    }

                    await this.exceptionHandler.render(originalError, context);
                }
            }
            catch (handlerCrashError)
            {
                // A userland handler crashed inside report() or render(). Log it
                // at ERROR level before falling back — without this the failure is
                // completely invisible in production. The fallback renders a
                // NEGOTIATED 500 (HTML page for a browser, JSON for an API client),
                // the same shape every other error gets; renderServerError carries
                // its own safety floor, so it cannot itself throw.
                log().channel("HTTP").error(
                    "Exception handler crashed — falling back to a negotiated 500.",
                    {
                        error: ThrownValueDescriber.messageOf(handlerCrashError),
                        stack: ThrownValueDescriber.stackOf(handlerCrashError),
                    }
                );

                this.exceptionHandler.renderServerError(context);
            }

            if (this.corsRequestProcessor !== null)
            {
                this.corsRequestProcessor.reapplyCorsHeadersAfterError(context);
            }

            return await this.finaliseResponse(context, null, "failed", scopeOutcomeRecorder);
        }
        finally
        {
            this.settleRequestScope(context, requestScopedInstanceStore, scopeOutcomeRecorder);
        }
    }

    /**
     * End the request scope's validity at the moment the request truly
     * settles. For buffered responses — and for any request whose armed
     * stream was discarded (HEAD, error reset) or already ended — that
     * moment is now: the handler has returned and nothing else may
     * legitimately read request-scoped state, so the store is disposed
     * immediately.
     *
     * A response leaving the kernel with a PENDING framework stream is
     * different: its producer has not even started yet (the first
     * consumer pull starts it, after this method runs) and it runs
     * inside this request's frame. Disposal is handed to the stream's
     * settlement — producer completion, explicit close, client
     * disconnect, heartbeat failure, producer failure, or the shutdown
     * drain — each of which releases the request exactly once, so
     * dispose-exactly-once is preserved. A pending stream that is never
     * consumed has no settlement; its store is simply collected with it
     * (a real server always consumes, cancels, or drains).
     *
     * Either way the store is disposed with the request's outcome. A
     * stream's settlement adds its own failure to the recorder, where a
     * failure recorded first — by the kernel, or by the controller
     * action invoker when a controller's exception handler rendered the
     * throw — still wins.
     */
    private settleRequestScope(
        context: Context,
        requestScopedInstanceStore: RequestScopedInstanceStore,
        scopeOutcomeRecorder: ScopeOutcomeRecorder
    ): void
    {
        const streamedBodyEngine = context.response.streamedBodyEngine;

        if (streamedBodyEngine !== null && streamedBodyEngine.isEnded === false)
        {
            streamedBodyEngine.onRequestSettled((streamOutcome) =>
            {
                if (streamOutcome.outcome === "failed")
                {
                    scopeOutcomeRecorder.recordFailure(streamOutcome.reason);
                }

                requestScopedInstanceStore.dispose(scopeOutcomeRecorder.outcome);
            });
            return;
        }

        requestScopedInstanceStore.dispose(scopeOutcomeRecorder.outcome);
    }

    /**
     * Resolve the active input transforms and arm the request with a single
     * composed runner, before any middleware or handler reads the body. The
     * runner applies each transform in declaration order over the parsed input;
     * the request invokes it once, lazily, at body-parse time. When no transforms
     * are active (none declared, or all excluded) the method returns early without
     * arming a runner — the body parser treats an unarmed request as identity, so it
     * behaves exactly as if untouched, with nothing allocated on that hot path.
     *
     * Transform instances are resolved through the container (so userland
     * transforms may carry injected dependencies) and cached across requests by
     * the resolver, making this per-request step a cheap Map lookup once warm.
     *
     * TODO (post-MVP): transform references are collected from the kernel's
     * `inputTransforms` field but are not `bind()`-ed, so they are not among the
     * roots `StructuralGraphValidator` walks at boot. A userland transform whose
     * constructor dependency is unsatisfiable therefore passes boot and only
     * throws on the first request that resolves it — a per-request 500, diverging
     * from the "errors surface at boot, never at first request" guarantee. Global
     * userland middleware shares this exact gap (also collected from a kernel
     * field, not bound). Planned fix: seed these kernel-collected DI references
     * into the structural-validation roots so an unsatisfiable dependency fails the
     * boot loudly. Tracked as a post-MVP ticket.
     *
     * `excludedTransforms` carries the matched route's
     * `.withoutInputTransform(...)` opt-outs; the stack builder filters them out
     * of the global order by reference. An empty list (the common case, and
     * every unmatched route) leaves the full global stack intact.
     */
    private async applyInputTransforms(
        context: Context,
        excludedTransforms: readonly InputTransformReference[]
    ): Promise<void>
    {
        const transformReferences = this.inputTransformStackBuilder.buildGlobalTransformStack(
            this.inputTransformGlobalRegistry,
            excludedTransforms
        );

        // Empty stack — no transforms declared, or all excluded for this route, and
        // every unmatched route — is the common case. Return without arming a runner:
        // an unarmed request is identity at the body parser, so this skips the closure
        // allocation and the `applyInputTransforms(runner)` call on the hot path,
        // mirroring MiddlewareRunner's empty-stack short-circuit.
        if (transformReferences.length === 0)
        {
            return;
        }

        const transformInstances: InputTransform[] = [];

        for (const transformReference of transformReferences)
        {
            transformInstances.push(await this.inputTransformResolver.resolve(transformReference));
        }

        const runner: InputTransformRunner = (input) =>
            transformInstances.reduce((accumulated, transform) => transform.apply(accumulated), input);

        context.request.applyInputTransforms(runner);
    }

    /**
     * The forwarded-request firewall. Runs before routing, but only when
     * the trusted-proxy policy requires eager validation (a trusted-hosts
     * allowlist is configured, or RFC 7239 mode is active); otherwise it
     * is a no-op and forwarded resolution stays lazy with zero overhead.
     *
     * Two rejections, both 400, both unwinding through the kernel's
     * exception pipeline:
     *  - conflicting forwarded headers (the RFC 7239 `Forwarded` header
     *    plus a legacy `X-Forwarded-*` header from a trusted peer), and
     *  - a request host outside the configured trusted-hosts allowlist —
     *    the check is on the EFFECTIVE host, so it covers both the direct
     *    `Host` header and a proxied `X-Forwarded-Host`.
     */
    private enforceForwardedRequestPolicy(context: Context): void
    {
        if (this.trustedProxyResolver.requiresEagerValidation() === false)
        {
            return;
        }

        if (context.request.hasConflictingForwardedHeaders())
        {
            throw new ConflictingForwardedHeadersException(
                "The request carried both the RFC 7239 Forwarded header and one or more legacy "
                + "X-Forwarded-* headers. With RFC 7239 mode enabled, the edge proxy must send only "
                + "Forwarded and strip the legacy headers."
            );
        }

        // Host firewall — explicitly gated on a configured allowlist. The
        // membership predicate fails closed, so the "no allowlist means no
        // restriction" opt-in lives here, visibly, rather than as a fail-open
        // default buried in the predicate.
        if (this.trustedProxyResolver.hasTrustedHostAllowlist)
        {
            const host = context.request.host();

            if (this.trustedProxyResolver.isTrustedHost(host) === false)
            {
                throw new UntrustedHostException(
                    `The request Host "${host}" is not in the configured trusted-hosts allowlist.`
                );
            }
        }
    }

    /**
     * The route-level content-negotiation gate. When a matched route declares
     * the media types it can produce (via `.produces(...)`), a request whose
     * `Accept` header matches none of them is rejected with 406 Not Acceptable
     * before the handler runs. Routes that declare nothing are never gated
     * (opt-in); an indifferent client (no / `*` Accept) always passes.
     *
     * The thrown `NotAcceptableException` unwinds to the kernel's exception
     * path and renders through the (negotiated) default handler — the same
     * 406 `context.respondTo` raises, rendered consistently.
     */
    private enforceProducesGate(context: Context, producedMediaTypes: readonly string[]): void
    {
        if (producedMediaTypes.length === 0)
        {
            return;
        }

        if (context.request.prefers(producedMediaTypes) === null)
        {
            throw new NotAcceptableException(
                `This resource cannot produce a representation acceptable to the request. Available: ${producedMediaTypes.join(", ")}.`
            );
        }

        // The route negotiates its representation on the Accept header, so
        // signal caches that a passing response varies on it.
        context.response.vary("Accept");
    }

    /**
     * The request-body size gate. Runs for matched routes only, before
     * the middleware stack is built, because middleware can read the
     * body too — both layers must be armed first.
     *
     * The effective limit is the route's `.maxBodySize(...)` override
     * when declared, otherwise the global `http.maxBodySize`. Two
     * enforcement layers share it: the `Content-Length` pre-check
     * rejects an honestly-declared oversized body here, without
     * buffering a byte, and arming `request.applyBodyLimit` makes the
     * later (lazy) body read reject bodies whose declared length was
     * absent or untruthful — before any parsing or validation. Both
     * throw `PayloadTooLargeException`, which unwinds through the
     * kernel's exception pipeline to a negotiated 413.
     *
     * `null` (no global configured and no route override — headless
     * kernels without `config/http.ts`) means no framework-layer cap;
     * Bun's transport ceiling still applies on a real server.
     */
    private enforceBodySizeLimit(context: Context, routeMaxBytes: number | null): void
    {
        const effectiveLimitBytes = routeMaxBytes ?? this.globalMaxBodySize;

        if (effectiveLimitBytes === null)
        {
            return;
        }

        this.requestBodyLimitGuard.enforce(context, effectiveLimitBytes);
        context.request.applyBodyLimit(effectiveLimitBytes);
    }

    /** Only a `GET` or a `HEAD` is ever answered with a public file. */
    private isPublicFileRequest(context: Context): boolean
    {
        return context.request.isGet() || context.request.isHead();
    }

    /**
     * The public file the request names, with its size and modification
     * time as they are on disk now, or `null` when it names none that can
     * be served: the request is no `GET` or `HEAD`, the index holds no
     * file at its path, or the file has gone since the index was built,
     * or is now reached through a symbolic link. Such a file is then
     * answered like any path with no file: by a route, or with the `404`.
     */
    private async findServablePublicFile(context: Context): Promise<ServablePublicFile | null>
    {
        if (this.isPublicFileRequest(context) === false)
        {
            return null;
        }

        const publicFile = this.publicFileIndex.find(context.request.path);

        if (publicFile === null)
        {
            return null;
        }

        const description = await this.publicFileIndex.describe(publicFile);

        if (description.outcome === "missing")
        {
            return null;
        }

        return { publicFile: publicFile, sizeInBytes: description.sizeInBytes, modifiedAt: description.modifiedAt };
    }

    /**
     * Answers a request with a public file, as the last step of the global
     * middleware stack, so the application's global middleware, its CORS
     * policy, the security headers and the request log all apply to a
     * file as they do to a route.
     *
     * Nothing a route declares applies, since no route matched: no group
     * or route middleware, so no session is started and no cookie is set
     * by the framework, no body-size step, no input transforms and no
     * per-route security-header setting. CORS is prepared as for a path
     * with no route, which leaves the application's global policy in
     * force, so a font or a script is served to an allowed origin.
     */
    private async dispatchPublicFile(
        context: Context,
        servablePublicFile: ServablePublicFile,
        requestScopedInstanceStore: RequestScopedInstanceStore,
        scopeOutcomeRecorder: ScopeOutcomeRecorder
    ): Promise<Response>
    {
        if (this.corsRequestProcessor !== null)
        {
            this.corsRequestProcessor.prepareRequestState(context, this.router, { status: "not-found" });
        }

        const globalMiddlewareStack = this.middlewareStackBuilder.buildGlobalMiddlewareStack(this.middlewareGlobalRegistry, []);

        const finalResponse = await this.middlewareRunner.run(context, globalMiddlewareStack, async () =>
        {
            this.publicFileResponder.respond(
                context,
                servablePublicFile.publicFile,
                servablePublicFile.sizeInBytes,
                servablePublicFile.modifiedAt
            );

            return context.response;
        }, requestScopedInstanceStore);

        return await this.finaliseResponse(context, finalResponse, "completed", scopeOutcomeRecorder);
    }

    /**
     * Renders the response for a request whose path did not dispatch to a
     * handler. Success outcomes (redirects, the automatic OPTIONS courtesy)
     * render directly here in the kernel; error outcomes (not found, method
     * not allowed) delegate to the fallback exception handler's negotiated
     * renders.
     *
     * A bare OPTIONS request — one not shaped like a CORS preflight — to a
     * path with handlers for other methods is answered with 204 No Content
     * plus an `Allow` header instead of a 405. Explicit `router.options(...)`
     * routes never reach this method (they resolve as matched), and true
     * preflights are short-circuited by the CORS middleware before the
     * kernel's dispatch closure runs.
     */
    private applyNonMatchedRouteResult(context: Context, routeResolveResult: RouteResolveResult): void
    {
        if (routeResolveResult.status === "redirect")
        {
            context.response.redirect(routeResolveResult.location, routeResolveResult.statusCode);
        }
        else if (routeResolveResult.status === "not-found")
        {
            this.exceptionHandler.renderNotFound(context);
        }
        else if (routeResolveResult.status === "method-not-allowed")
        {
            const allowHeader = this.composeAllowHeaderWithOptions(routeResolveResult.allowHeader);

            if (this.isBareOptionsRequest(context))
            {
                context.response.setHeader("Allow", allowHeader).noContent();
            }
            else
            {
                this.exceptionHandler.renderMethodNotAllowed(context, allowHeader);
            }
        }
    }

    /**
     * True when the request is an OPTIONS request that is not shaped like a
     * CORS preflight, as defined by the single preflight-shape predicate
     * owned by `CorsRequestProcessor.isPreflightShaped`. When the CORS layer
     * is active a true preflight never reaches the kernel's dispatch closure;
     * when it is not (headless kernels), a preflight-shaped request still
     * falls through to the 405 render rather than receiving the automatic
     * OPTIONS courtesy.
     */
    private isBareOptionsRequest(context: Context): boolean
    {
        if (context.request.isOptions() === false)
        {
            return false;
        }

        return CorsRequestProcessor.isPreflightShaped(context.request) === false;
    }

    /**
     * Every routed path answers OPTIONS — explicitly via a registered route
     * or automatically via the kernel's 204 courtesy — so the `Allow` headers
     * the kernel renders (the negotiated 405 and the courtesy itself)
     * advertise OPTIONS even when no OPTIONS route is registered
     * (RFC 9110 §10.2.1: an `Allow` field lists the target resource's
     * currently supported methods). The bucket-level allow header
     * deliberately stays registration-only: the CORS preflight responder
     * derives `Access-Control-Allow-Methods` from it, and the automatic
     * courtesy must not widen a preflight's allowed methods.
     */
    private composeAllowHeaderWithOptions(allowHeader: string): string
    {
        if (allowHeader.includes(HttpMethod.OPTIONS))
        {
            return allowHeader;
        }

        return `${allowHeader}, ${HttpMethod.OPTIONS}`;
    }

    /**
     * Build a per-request route handler invoker that closes over the
     * request-scoped store and the request's outcome recorder. Owning
     * this logic here (rather than inside `Router`) keeps the Router free
     * of container and controller concerns.
     *
     * A throw leaving the handler's invocation is recorded here, before
     * it unwinds through the middleware: a middleware that catches it
     * around `next()` and answers with a response of its own would
     * otherwise leave the request looking completed.
     */
    private createRouteHandlerInvoker(
        requestScopedInstanceStore: RequestScopedInstanceStore,
        scopeOutcomeRecorder: ScopeOutcomeRecorder
    ): RouteHandlerInvoker
    {
        return async (handler: RouteHandler, context: Context): Promise<HttpResponse> => {

            try
            {
                if (isControllerActionReference(handler))
                {
                    return await this.controllerActionInvoker.invoke(
                        handler,
                        context,
                        requestScopedInstanceStore,
                        scopeOutcomeRecorder
                    );
                }

                return await this.plainHandlerInvoker.invoke(handler as RoutePlainHandler, context);
            }
            catch (handlerError)
            {
                const originalError = handlerError instanceof AlreadyReportedError
                    ? handlerError.original
                    : handlerError;

                scopeOutcomeRecorder.recordFailure(
                    RequestAbortClassifier.failureReasonForThrow(originalError, context.request.signal)
                );

                throw handlerError;
            }
        };
    }

    /**
     * The one point every response the kernel answers leaves through,
     * success and error paths alike. Its steps, in order: the session is
     * saved and its cookie queued; the queued cookies are written; the
     * `Date` header and the request's id are stamped; the cache headers
     * are settled; the security headers are stamped; the listeners
     * registered with `context.onResponseFinalised()` are called; and a
     * `HEAD` response loses its body.
     *
     * `dispatchEnding` says which path of the dispatch came here. A request
     * whose signal has fired is `aborted` whichever path that was, since
     * whoever made it may never read the response.
     */
    private async finaliseResponse(
        context: Context,
        handlerResponse: HttpResponse | null,
        dispatchEnding: "completed" | "failed",
        scopeOutcomeRecorder: ScopeOutcomeRecorder
    ): Promise<Response>
    {
        // On a successful dispatch path, handlerResponse is always context.response —
        // the runtime guards in PlainHandlerInvoker, ControllerActionInvoker, and
        // MiddlewareRunner all throw if anything other than context.response is
        // returned, so the two are guaranteed to be the same instance.
        //
        // handlerResponse is null only for the null-case paths — error handling,
        // non-matched routes, and any short-circuiting that bypasses normal dispatch.
        // Those paths populate context.response directly (e.g. the 404/405 setters
        // and the catch-block reset), so falling back to context.response here is
        // always correct.
        const finalResponse = handlerResponse ?? context.response;
        const requestEnding: RequestEnding = context.request.signal.aborted === true ? "aborted" : dispatchEnding;

        // First, so the session's cookie is in the jar the flush below writes.
        // Every error path resets the response before it gets here, so the
        // cookie is queued after the reset, never wiped by it. Skipped, with
        // its await, on a kernel with no session.
        if (this.sessionBinding !== null)
        {
            await this.finaliseSession(context, finalResponse, requestEnding, scopeOutcomeRecorder);
        }

        // Flush queued cookies BEFORE the Date stamp and the HEAD branch, so a
        // Set-Cookie header rides even a HEAD or error response. This is the
        // single terminating point both the success and error paths funnel
        // through — Set-Cookie is emitted exactly once and is invisible to
        // userland, rather than a registrable (skippable) middleware. Skipped,
        // with its await, when no cookie is queued, since the flush writes
        // only the queued cookies.
        if (context.response.hasQueuedCookies())
        {
            await this.flushCookies(context, finalResponse, requestEnding, scopeOutcomeRecorder);
        }

        this.stampDateHeader(finalResponse);
        this.stampRequestIdHeader(context, finalResponse);

        // After the cookie flush, since a `Set-Cookie` header is one of the
        // two things that make a response private, and as the last writer of
        // the cache headers: nothing below touches them or `Set-Cookie`.
        this.cacheHeaderGuard.apply(context, finalResponse);

        // After the cookie flush (whose failure branch replaces the response's
        // Headers instance via `reset()`) and before the HEAD branch, so HEAD
        // responses carry the headers too. Restores any security-family values
        // preserved from before an error reset first, then stamps the policy —
        // both set-if-absent, like the Date stamp. The renderer is asked
        // for the development server at each response, since that server
        // starts and stops while this one runs; outside development the
        // answer is always that there is none.
        this.securityHeaderStamper.stampResponse(
            context,
            finalResponse,
            this.viewRenderer === null ? null : this.viewRenderer.frontEndDevelopmentServerOrigin()
        );

        // Last, so a listener reads the response as the client is sent it.
        this.notifyResponseFinalisedListeners(context, finalResponse, requestEnding);

        if (context.request.isMethod(HttpMethod.HEAD))
        {
            // A HEAD response carries no body, so a streamed body must be
            // properly discarded (its source cancelled, its producer never
            // run) rather than dropped unconsumed.
            finalResponse.discardBody();

            return new Response(null, {
                status: finalResponse.status,
                headers: finalResponse.headers,
            });
        }

        return finalResponse.toBunResponse();
    }

    /**
     * Has the session system save what the request changed and queue the
     * session's cookie. A kernel with no session binding does nothing here.
     *
     * A save that fails must not send a response that reads as a success
     * the session never recorded: on a request that completed, the response
     * is replaced by a negotiated 500, and no session cookie is sent. On a
     * request that had already failed or been aborted, the response was not
     * a success, so it stands. Either way the failure is logged here, and
     * the session system does not try the save again.
     */
    private async finaliseSession(
        context: Context,
        response: HttpResponse,
        requestEnding: RequestEnding,
        scopeOutcomeRecorder: ScopeOutcomeRecorder
    ): Promise<void>
    {
        if (this.sessionBinding === null)
        {
            return;
        }

        try
        {
            await this.sessionBinding.finalise(context, requestEnding);
        }
        catch (sessionSaveError)
        {
            log().channel("HTTP").error(
                requestEnding === "completed"
                    ? "The session could not be saved during response finalisation — emitting a 500 with no session cookie."
                    : "The session could not be saved during response finalisation — the response, already not a success, "
                        + "is sent as it is, with no session cookie.",
                {
                    method: context.request.method,
                    path: context.request.path,
                    requestEnding: requestEnding,
                    error: ThrownValueDescriber.messageOf(sessionSaveError),
                    stack: ThrownValueDescriber.stackOf(sessionSaveError),
                }
            );

            if (requestEnding !== "completed")
            {
                return;
            }

            scopeOutcomeRecorder.recordFailure("threw");
            this.replaceWithServerError(context, response);
        }
    }

    /**
     * Encrypt / sign the queued cookies and append their `Set-Cookie` headers.
     * A flush failure (an oversized cookie, a `__Host-`/`__Secure-` prefix
     * violation, `SameSite=None` without `Secure`) must never escape to Bun as
     * an unhandled rejection at finalisation: log it loudly and emit a clean
     * 500 instead. The manager builds and validates every header before
     * appending any, so a mid-flush failure leaves no partial Set-Cookie state;
     * the response is then replaced by a negotiated 500 (see
     * {@link replaceWithServerError}), which empties the cookie jar, and the
     * request is recorded as failed.
     *
     * The session's cookie is the one cookie sent anyway: its save already
     * stands, so a browser that never received the cookie could not reach
     * the session it names. See {@link resendSessionCookie}.
     */
    private async flushCookies(
        context: Context,
        response: HttpResponse,
        requestEnding: RequestEnding,
        scopeOutcomeRecorder: ScopeOutcomeRecorder
    ): Promise<void>
    {
        try
        {
            await this.cookieManager.flush(context);
        }
        catch (error)
        {
            log().channel("HTTP").error(
                "Cookie flush failed during response finalisation — emitting a 500.",
                {
                    error: ThrownValueDescriber.messageOf(error),
                    stack: ThrownValueDescriber.stackOf(error),
                }
            );

            scopeOutcomeRecorder.recordFailure("threw");
            this.replaceWithServerError(context, response);

            await this.resendSessionCookie(context, requestEnding);
        }
    }

    /**
     * Queues the session's cookie again, and writes it, after a cookie
     * flush failure emptied the jar. The session was already finalised for
     * this request, so the session system saves nothing here: it only
     * queues the cookie its save recorded. If writing fails a second time,
     * the session's own cookie is what cannot be written, and the 500 goes
     * without it.
     */
    private async resendSessionCookie(context: Context, requestEnding: RequestEnding): Promise<void>
    {
        if (this.sessionBinding === null)
        {
            return;
        }

        try
        {
            await this.sessionBinding.finalise(context, requestEnding);
            await this.cookieManager.flush(context);
        }
        catch (resendError)
        {
            log().channel("HTTP").error(
                "The session's cookie could not be written after a cookie flush failure — the 500 is sent without it.",
                {
                    method: context.request.method,
                    path: context.request.path,
                    error: ThrownValueDescriber.messageOf(resendError),
                    stack: ThrownValueDescriber.stackOf(resendError),
                }
            );
        }
    }

    /**
     * Replaces whatever the response held with a negotiated 500, for a
     * failure met while finalising it. Security-family header values are
     * captured first, so the stamp restores them onto the 500; the reset
     * clears the headers, the body and the cookie jar; the 500 renders
     * through the default handler, HTML for a browser and JSON for an API
     * client, as every other error does; and the CORS headers are applied
     * again, since the reset removed them and a cross-origin caller could
     * not otherwise read the error.
     */
    private replaceWithServerError(context: Context, response: HttpResponse): void
    {
        this.securityHeaderStamper.preserveSecurityHeadersBeforeReset(context, response);
        response.reset();
        this.exceptionHandler.renderServerError(context);

        if (this.corsRequestProcessor !== null)
        {
            this.corsRequestProcessor.reapplyCorsHeadersAfterError(context);
        }
    }

    /**
     * Sets the `Date` response header per RFC 7231 §7.1.1.2: "An
     * origin server MUST send a Date header field in all responses".
     * The value is the current `Clock.now()` rendered as IMF-fixdate,
     * which (a) ensures the timestamp is current at the moment the
     * response is finalised — not the moment the request arrived —
     * and (b) lets tests use `FrozenClock`/`OffsetClock` to make the
     * header deterministic.
     *
     * If the handler set a `Date` header explicitly (e.g. echoing
     * back an upstream timestamp, or proxying), that value is left
     * alone — the spec's MUST clause only requires *a* Date header,
     * not the framework's own reading of the clock. Userland
     * intent always wins over framework default.
     */
    private stampDateHeader(response: HttpResponse): void
    {
        if (response.headers.has("Date"))
        {
            return;
        }

        response.headers.set("Date", this.dateHeaderValueCache.valueAt(Clock.now()));
    }

    /**
     * Calls the listeners registered with `context.onResponseFinalised()`,
     * each once and in the order they were registered, with the finalised
     * response and how the request ended. A listener that throws is logged
     * here and neither stops the others nor changes the response: a
     * listener observes a response that is already settled, so its failure
     * must not cost the client that response.
     *
     * An async listener is not waited for, so the response is never held
     * back by one. Its rejection is logged the same way. Left unhandled it
     * would end the process, since the runtime exits on a rejection
     * nothing handles.
     */
    private notifyResponseFinalisedListeners(context: Context, response: HttpResponse, requestEnding: RequestEnding): void
    {
        const logListenerFailure = (listenerError: unknown): void =>
        {
            log().channel("HTTP").error(
                "A listener registered with context.onResponseFinalised() threw. The response is sent as it was finalised.",
                {
                    method: context.request.method,
                    path: context.request.path,
                    error: ThrownValueDescriber.messageOf(listenerError),
                    stack: ThrownValueDescriber.stackOf(listenerError),
                }
            );
        };

        for (const notifyResponseFinalised of context.closeResponseFinalisedListeners())
        {
            try
            {
                // Typed `void`, yet an async listener hands back a promise.
                const pendingListener: unknown = notifyResponseFinalised(response, requestEnding);

                if (pendingListener instanceof Promise)
                {
                    pendingListener.catch(logListenerFailure);
                }
            }
            catch (listenerError)
            {
                logListenerFailure(listenerError);
            }
        }
    }

    /**
     * Sets the `X-Request-Id` response header to the request's id, when
     * the request has one and the request id policy sends the header. It
     * is set here, as the response is finalised, so a response an error
     * path rebuilt carries it too.
     *
     * A value the application set on the response itself is left alone:
     * an application that sends its own id has said which one its clients
     * should see.
     */
    private stampRequestIdHeader(context: Context, response: HttpResponse): void
    {
        const requestId = context.request.id;

        if (
            requestId === null
            || this.requestIdPolicy.sendsResponseHeader === false
            || response.headers.has(RequestIdPolicy.RESPONSE_HEADER)
        )
        {
            return;
        }

        response.headers.set(RequestIdPolicy.RESPONSE_HEADER, requestId);
    }
}
