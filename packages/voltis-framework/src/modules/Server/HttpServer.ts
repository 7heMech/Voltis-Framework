import type { ServiceContainer } from "#voltis/modules/Container/ServiceContainer";
import { ThrownValueDescriber } from "#voltis/modules/ExceptionHandling/ThrownValueDescriber";
import { HttpKernel } from "#voltis/modules/Http/HttpKernel";
import { CorsRequestProcessor } from "#voltis/modules/Http/Cors/CorsRequestProcessor";
import type { ExceptionHandlerMapping } from "#voltis/modules/Http/ExceptionHandling/ExceptionHandlerMapping";
import { LoggedRequestAddress } from "#voltis/modules/Http/ExceptionHandling/LoggedRequestAddress";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { Context } from "#voltis/modules/Http/Context";
import { HttpScheme } from "#voltis/modules/Http/Enums/HttpScheme";
import { ForwardedHeaderResolver } from "#voltis/modules/Http/TrustedProxy/ForwardedHeaderResolver";
import { CookieManager } from "#voltis/modules/Http/Cookies/CookieManager";
import { SecurityHeaderStamper } from "#voltis/modules/Http/SecurityHeaders/SecurityHeaderStamper";
import { RequestAbortBroker } from "#voltis/modules/Http/RequestAbortBroker";
import { ActiveRequestRegistry } from "#voltis/modules/Server/ActiveRequestRegistry";
import { PortInUseError } from "#voltis/modules/Server/Errors/PortInUseError";
import type { GracefulStopOutcome } from "#voltis/modules/Server/Types/GracefulStopOutcome";
import { DEFAULT_HTTP_DRAIN_TIMEOUT_MS } from "#voltis/modules/System/Config/ShutdownConfig";
import type { ResolvedStreamingConfig } from "#voltis/modules/Http/Streaming/Config/StreamingConfig";
import type { RequestAuthBinding } from "#voltis/modules/Http/Auth/Contracts/RequestAuthBinding";
import type { RequestSessionBinding } from "#voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import type { BracketKeyExpander } from "#voltis/modules/Utilities/BracketKeyExpander/BracketKeyExpander";
import { JsonBodyShapeGuard } from "#voltis/modules/Http/Inputs/JsonBodyShapeGuard";
import { PromiseSettlement } from "#voltis/modules/Utilities/PromiseSettlement/PromiseSettlement";
import { ByteSize } from "#voltis/modules/Utilities/ByteSize/ByteSize";
import { InputTransformGlobalRegistry } from "#voltis/modules/Http/Inputs/Transforms/InputTransformGlobalRegistry";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import type { UrlGenerator } from "#voltis/modules/Http/Url/UrlGenerator";
import { log } from "#voltis/modules/Logging/Helpers/log";
import type { ViewRenderer } from "#voltis/modules/View/Rendering/ViewRenderer";
import { FormMethodOverride } from "#voltis/modules/Http/FormMethodOverride";
import { RequestIdPolicy } from "#voltis/modules/Http/RequestId/RequestIdPolicy";
import { ReferringPagePolicy } from "#voltis/modules/Http/ReferringPagePolicy";
import type { PublicFileIndex } from "#voltis/modules/Http/PublicFiles/PublicFileIndex";
import type { ErrorViewMap } from "#voltis/modules/Http/ExceptionHandling/ErrorViewMap";

export type HttpServerOptions = {
    readonly router: Router;
    readonly middlewareGlobalRegistry: MiddlewareGlobalRegistry;
    // The application-wide input-transform registry, forwarded to the kernel
    // alongside the middleware registry. Optional — a headless boot with no
    // declared transforms omits it and the kernel uses an empty registry.
    readonly inputTransformGlobalRegistry?: InputTransformGlobalRegistry;
    readonly corsRequestProcessor: CorsRequestProcessor | null;
    readonly serviceContainer: ServiceContainer;
    readonly trustedProxyResolver: ForwardedHeaderResolver;
    readonly cookieManager: CookieManager;
    // Stamps the default security response headers — threaded into the
    // kernel for finalisation, and applied by this server to the two
    // transport-level responses that never reach the kernel (the
    // drain-guard 503 and the last-resort 500).
    readonly securityHeaderStamper: SecurityHeaderStamper;
    // Resolved once at boot and threaded so each per-request Context can build
    // its Redirector synchronously. Absent on a headless boot with no
    // HttpFrameworkModule — `context.redirect` then throws if used.
    readonly urlGenerator?: UrlGenerator | undefined;
    readonly exceptionHandlers?: readonly ExceptionHandlerMapping[];
    // The global `http.maxBodySize` in bytes, threaded from the merged
    // config by SystemKernel (like hostname/port). `null` / omitted —
    // headless boots without `config/http.ts` — disables the framework
    // cap and leaves Bun's own transport default in charge.
    readonly globalMaxBodySize?: number | null;
    // Expands bracket-notation form / query keys; threaded into each request at construction.
    readonly inputExpander: BracketKeyExpander;
    // Holds each request's JSON body to the `http.jsonBody` limits; threaded
    // into each request at construction. The default limits when omitted.
    readonly jsonBodyShapeGuard?: JsonBodyShapeGuard | undefined;
    // Resolved streaming settings (SSE heartbeat interval), threaded from the
    // merged config by SystemKernel like `globalMaxBodySize`. Omitted on
    // headless boots — the response helpers then use the framework default.
    readonly streamingConfig?: ResolvedStreamingConfig | undefined;
    // The session system, handed to the kernel, which saves each request's
    // session, and to each request's Context, which reads `context.session`
    // through it. Optional — a boot without the Session module has none.
    readonly sessionBinding?: RequestSessionBinding | undefined;
    // The auth system, handed to each request's Context, which reads
    // `context.auth` and `context.user` through it. Optional — a boot
    // without the Auth module has none.
    readonly authBinding?: RequestAuthBinding | undefined;
    // The view renderer, handed to each request's Context so its response
    // can render a view. Optional — a boot without the View module has
    // none, and `response.view()` then throws if used.
    readonly viewRenderer?: ViewRenderer | undefined;
    // Whether a form may name the method its request is handled as
    // (`http.allowMethodSpoofing`), handed to each request. Optional —
    // off when omitted.
    readonly allowMethodSpoofing?: boolean | undefined;
    // Whether each request is given an id, and where the id is shown (the
    // `http.requestId` block): the server makes each request's id by it and
    // hands it on to the kernel. Optional — the standard policy when
    // omitted.
    readonly requestIdPolicy?: RequestIdPolicy | undefined;
    // The files of the application's `public/` folder, handed to the
    // kernel, which serves them ahead of routing. Optional — a server
    // given none serves no public file.
    readonly publicFileIndex?: PublicFileIndex | undefined;
    // The views the application mapped to error statuses, handed to the
    // kernel's default exception handler. Optional — a server given none
    // renders the built-in error page for every status.
    readonly errorViews?: ErrorViewMap | undefined;
};

export type HttpServerStopOptions = {
    /**
     * The HTTP drain window: how long in-flight requests get to finish
     * before the drain terminates them — one SHARED budget for all
     * in-flight requests collectively, never per request
     * (`app.shutdown.httpDrainTimeoutMs`, resolved by the shutdown
     * sequence). `0` skips the window entirely, and a non-finite value
     * (`NaN`, `±Infinity`) is treated the same — the deadline arithmetic
     * needs a finite number to terminate. Omitted — direct calls
     * outside a coordinated shutdown — falls back to the framework's
     * `DEFAULT_HTTP_DRAIN_TIMEOUT_MS`.
     */
    readonly httpDrainTimeoutMs?: number | undefined;
    /**
     * Observer for drain progress, invoked with the live in-flight request
     * count on each poll tick — feeds the console reporter's spinner.
     */
    readonly onDrainProgress?: ((pendingRequests: number) => void) | undefined;
};

export class HttpServer
{
    // How long handlers aborted by the deadline fan-out get to unwind and
    // answer their still-connected clients before any connection is
    // force-closed — one shared window for all of them collectively,
    // never a per-request allowance.
    private static readonly FORCE_DRAIN_GRACE_MS: number = 1_000;

    // How long Bun's forced stop may take to settle before the drain moves
    // on regardless — a runtime that never settles must not hold shutdown
    // open.
    private static readonly FORCE_CLOSE_SETTLE_MS: number = 500;

    // Cadence of the drain's pendingRequests progress polling. It is also
    // how long the drain goes on waiting once no request is in flight,
    // before it closes the connections that are left (see
    // awaitGracefulStop).
    private static readonly DRAIN_POLL_INTERVAL_MS: number = 250;

    // How far the transport ceiling sits above the largest body-size
    // limit, so the framework's own 413 answers before Bun's — see
    // resolveBunBodySizeCeiling for how the value was chosen.
    private static readonly TRANSPORT_CEILING_MARGIN_BYTES: number = ByteSize.mebibytes(4);

    /**
     * How long a connection may carry no data before the runtime closes
     * it, in seconds: between two requests, while a request is still
     * arriving, and while a handler is working and has not started its
     * answer. A request that takes longer than this to start its answer
     * is closed with no answer, and its signal aborts, as it does when a
     * client disconnects: a handler that does not watch the signal runs
     * on.
     *
     * The runtime counts in steps of four seconds, so it closes a quiet
     * connection after 33 to 36 seconds. That is always after the thirty
     * seconds a page's `VoltisClient` waits by default, so a call from a
     * page ends with the client's own error first, and a request answered
     * within those thirty seconds is never closed. A streamed response
     * has no such limit: the fetch handler turns it off for that request.
     *
     * TODO(VOLT-385): read this from a `server.*` setting.
     */
    private static readonly IDLE_TIMEOUT_SECONDS: number = 35;

    private readonly httpKernel: HttpKernel;
    private readonly router: Router;
    private readonly trustedProxyResolver: ForwardedHeaderResolver;
    private readonly cookieManager: CookieManager;
    private readonly securityHeaderStamper: SecurityHeaderStamper;
    private readonly urlGenerator: UrlGenerator | undefined;
    private readonly globalMaxBodySize: number | null;
    private readonly inputExpander: BracketKeyExpander;
    private readonly jsonBodyShapeGuard: JsonBodyShapeGuard;
    private readonly streamingConfig: ResolvedStreamingConfig | undefined;
    private readonly sessionBinding: RequestSessionBinding | undefined;
    private readonly authBinding: RequestAuthBinding | undefined;
    private readonly viewRenderer: ViewRenderer | undefined;
    private readonly allowMethodSpoofing: boolean;
    private readonly requestIdPolicy: RequestIdPolicy;
    // One for the running application, shared by every request, so its
    // warning is logged once.
    private readonly referringPagePolicy: ReferringPagePolicy;
    private readonly activeRequestRegistry: ActiveRequestRegistry = new ActiveRequestRegistry();
    private server: ReturnType<typeof Bun.serve> | null = null;
    private draining: boolean = false;
    private activeStop: Promise<void> | null = null;

    // Requests served to completion since this listener started —
    // incremented at each request's terminal state (its broker's
    // release), so in-flight requests are "active", never yet "served",
    // and drain-refused 503s are never counted at all. Surfaced to the
    // instance status file. Overflow is a non-concern: doubles are
    // integer-exact to 2^53 - 1 (~285 years at a million requests per
    // second), and increments past that FREEZE the value rather than
    // wrap — no crash, no negatives, and the snapshot validator turns a
    // frozen 2^53 into "stats unavailable" on the read side.
    private requestsServedCount: number = 0;

    // The server's bound scheme is fixed for its lifetime — captured once
    // from `server.url` after `Bun.serve(...)` returns, never recomputed
    // per request. Defaults to http until `start()` reads the real value.
    private boundScheme: HttpScheme = HttpScheme.Http;

    public constructor(options: HttpServerOptions)
    {
        this.router = options.router;
        this.trustedProxyResolver = options.trustedProxyResolver;
        this.cookieManager = options.cookieManager;
        this.securityHeaderStamper = options.securityHeaderStamper;
        this.urlGenerator = options.urlGenerator;
        this.globalMaxBodySize = options.globalMaxBodySize ?? null;
        this.inputExpander = options.inputExpander;
        this.jsonBodyShapeGuard = options.jsonBodyShapeGuard ?? JsonBodyShapeGuard.standard();
        this.streamingConfig = options.streamingConfig;
        this.sessionBinding = options.sessionBinding;
        this.authBinding = options.authBinding;
        this.viewRenderer = options.viewRenderer;
        this.allowMethodSpoofing = options.allowMethodSpoofing ?? FormMethodOverride.ALLOWED_BY_DEFAULT;
        this.requestIdPolicy = options.requestIdPolicy ?? RequestIdPolicy.standard();
        this.referringPagePolicy = new ReferringPagePolicy(options.securityHeaderStamper.referrerPolicy);

        this.httpKernel = new HttpKernel({
            router: options.router,
            middlewareGlobalRegistry: options.middlewareGlobalRegistry,
            inputTransformGlobalRegistry: options.inputTransformGlobalRegistry ?? new InputTransformGlobalRegistry(),
            corsRequestProcessor: options.corsRequestProcessor,
            serviceContainer: options.serviceContainer,
            trustedProxyResolver: options.trustedProxyResolver,
            cookieManager: options.cookieManager,
            securityHeaderStamper: options.securityHeaderStamper,
            exceptionHandlers: options.exceptionHandlers ?? [],
            globalMaxBodySize: this.globalMaxBodySize,
            ...(options.sessionBinding !== undefined ? { sessionBinding: options.sessionBinding } : {}),
            ...(options.publicFileIndex !== undefined ? { publicFileIndex: options.publicFileIndex } : {}),
            ...(options.errorViews !== undefined ? { errorViews: options.errorViews } : {}),
            ...(options.viewRenderer !== undefined ? { viewRenderer: options.viewRenderer } : {}),
            ...(options.urlGenerator !== undefined ? { urlGenerator: options.urlGenerator } : {}),
            requestIdPolicy: this.requestIdPolicy,
        });
    }

    public start(hostname: string = "0.0.0.0", port: number = 80): void
    {
        // A restarted server begins with fresh stop state and counters — a
        // stale memoised stop, draining flag, or served count from a
        // previous listener must not leak in.
        this.draining = false;
        this.activeStop = null;
        this.requestsServedCount = 0;

        try
        {
            this.server = this.createNativeServer(hostname, port);
        }
        catch (bindError)
        {
            if ((bindError as NodeJS.ErrnoException).code === "EADDRINUSE")
            {
                throw new PortInUseError({ hostname: hostname, port: port, cause: bindError });
            }

            throw bindError;
        }

        // The bound scheme is constant for the server's lifetime; read it
        // once here rather than on every request. (`server.url.protocol`
        // reflects whether `Bun.serve` was configured with TLS.)
        this.boundScheme = this.server.url.protocol === "https:" ? HttpScheme.Https : HttpScheme.Http;

        log().channel("Server").info(`HTTP server started on ${this.server.hostname}:${this.server.port}`);
    }

    /**
     * Bind the native listener. Bind failures rethrow untouched except
     * EADDRINUSE, which `start()` maps to the typed {@link PortInUseError}
     * — the single-instance guard has already run by then, so the port's
     * holder is a foreign process, not another instance of this app.
     */
    private createNativeServer(hostname: string, port: number): ReturnType<typeof Bun.serve>
    {
        const maxRequestBodySize = this.resolveBunBodySizeCeiling();

        return Bun.serve({
            hostname: hostname,
            port: port,
            idleTimeout: HttpServer.IDLE_TIMEOUT_SECONDS,
            ...(maxRequestBodySize !== null ? { maxRequestBodySize: maxRequestBodySize } : {}),
            fetch: async (request, server) => {
                // Once draining, refuse before any framework work. Necessary,
                // not defensive: Bun's graceful stop() closes the listener
                // and each idle keep-alive connection that has served a
                // request, but a request whose bytes
                // were already arriving when the drain began is still
                // delivered here (as, on some platforms, is the first
                // request on a connection opened just before the drain).
                // Without this guard it would run through the full kernel on
                // a server that is shutting down. `Connection: close` makes
                // the transport end the connection after this response.
                if (this.draining === true)
                {
                    // This response never reaches the kernel's finalisation,
                    // so the security headers are applied here — gated on the
                    // bound scheme for HSTS, since no request context exists —
                    // and it is marked never to be stored: no cache should
                    // answer a later request with a refusal meant for this one.
                    const drainResponseHeaders = new Headers({
                        "Connection": "close",
                        "Retry-After": "1",
                        "Cache-Control": "no-store",
                    });
                    this.securityHeaderStamper.applyToHeaders(
                        drainResponseHeaders,
                        this.boundScheme === HttpScheme.Https,
                        this.frontEndDevelopmentServerOrigin()
                    );

                    return new Response(null, {
                        status: 503,
                        headers: drainResponseHeaders,
                    });
                }

                const remoteIp = server.requestIP(request)?.address ?? null;

                // One abort authority per request, shared by request.signal
                // and the response's stream teardown. Tracked for the
                // shutdown drain; the broker's release — every request's
                // terminal invariant — is what untracks it.
                const abortBroker = RequestAbortBroker.fromNativeRequest(request);
                this.activeRequestRegistry.track(abortBroker);

                // Served means COMPLETED: the broker's release is every
                // request's terminal invariant (buffered response handed
                // over, stream reached its terminal state, or the
                // transport's last-resort 500 answered), so counting there
                // keeps "served" and "active" disjoint — a request is one
                // or the other, never both.
                abortBroker.onRelease(() =>
                {
                    this.requestsServedCount += 1;
                });

                try
                {
                    const context = Context.create(request, {
                        remoteIp: remoteIp,
                        scheme: this.boundScheme,
                        trustedProxyResolver: this.trustedProxyResolver,
                        cookieResolver: this.cookieManager,
                        urlGenerator: this.urlGenerator,
                        inputExpander: this.inputExpander,
                        jsonBodyShapeGuard: this.jsonBodyShapeGuard,
                        abortBroker: abortBroker,
                        streamingConfig: this.streamingConfig,
                        sessionBinding: this.sessionBinding,
                        authBinding: this.authBinding,
                        viewRenderer: this.viewRenderer,
                        contentSecurityPolicyUsesNonce: this.securityHeaderStamper.policyUsesNonce,
                        allowMethodSpoofing: this.allowMethodSpoofing,
                        requestId: this.requestIdPolicy.newRequestId(),
                        referringPagePolicy: this.referringPagePolicy,
                    });

                    const bunResponse = await this.httpKernel.handle(context);

                    if (context.response.hasStreamingBody)
                    {
                        // A streamed response (SSE, exports) outlives dispatch —
                        // the idle limit (IDLE_TIMEOUT_SECONDS) would end a quiet
                        // stream, so it is turned off for this request only. Heartbeats
                        // (SSE) and stream teardown provide liveness instead;
                        // the stream engine releases the broker at its terminal
                        // state.
                        server.timeout(request, 0);

                        const streamEngine = context.response.streamedBodyEngine;

                        if (streamEngine !== null)
                        {
                            this.activeRequestRegistry.markStreaming(abortBroker, streamEngine);

                            // A stream armed while the drain is already running
                            // must not outlive the deadline the fan-out has
                            // passed — end it before it reaches the wire. Read
                            // via the getter: the entry guard narrowed the field
                            // itself to false for this closure, but dispatch may
                            // have overlapped the start of a drain.
                            if (this.isDraining === true)
                            {
                                streamEngine.endForServerShutdown();
                            }
                        }
                    }
                    else
                    {
                        // Buffered response: the body is fully materialised, so
                        // nothing framework-side consumes the signal again —
                        // detach from the native signal deterministically.
                        abortBroker.release();
                    }

                    return bunResponse;
                }
                catch (dispatchError)
                {
                    // Transport-level last resort for a throw the kernel's
                    // containment never saw (e.g. an unsupported HTTP
                    // method rejected while building the request). Release
                    // the broker — idempotent, and releasing untracks —
                    // so the registry never strands the entry; a `finally`
                    // would be wrong, since a successful streaming
                    // response must keep its broker alive until the stream
                    // engine's own terminal state. Answering the bare 500
                    // here (rather than rethrowing) keeps the failure
                    // surface framework-owned — Bun's default rendering
                    // would serve an HTML stack page in development.
                    abortBroker.release();

                    log().channel("Server").error(
                        "Request dispatch failed before the HTTP kernel's exception containment — answering a bare 500.",
                        {
                            method: request.method,
                            url: LoggedRequestAddress.hidingSecrets(request.url),
                            error: ThrownValueDescriber.messageOf(dispatchError),
                        }
                    );

                    // Like the drain-guard 503, this bypasses the kernel's
                    // finalisation — stamp the security headers here, HSTS
                    // gated on the bound scheme, and mark it never to be
                    // stored.
                    const lastResortResponseHeaders = new Headers({ "Cache-Control": "no-store" });
                    this.securityHeaderStamper.applyToHeaders(
                        lastResortResponseHeaders,
                        this.boundScheme === HttpScheme.Https,
                        this.frontEndDevelopmentServerOrigin()
                    );

                    return new Response(null, { status: 500, headers: lastResortResponseHeaders });
                }
            },
        });
    }

    /**
     * Stop the server with a bounded, stream-aware drain. Idempotent — a
     * no-op when the server was never started, and concurrent calls share
     * one drain — so it is safe to call from a graceful shutdown path
     * regardless of whether `start()` ran. The sequence:
     *
     *   1. Flip the draining flag, so any request that still reaches the
     *      fetch closure is refused with `503` + `Retry-After: 1` +
     *      `Connection: close` before any framework work.
     *   2. Proactively end open server-sent event streams — they never end
     *      on their own, so Bun's graceful stop would wait on them forever;
     *      clients auto-reconnect onto the replacement process.
     *   3. Close the listener via Bun's graceful `server.stop()` — which
     *      also closes each idle keep-alive connection that has served a
     *      request — and give finite in-flight work (buffered handlers,
     *      downloads, uploads) the drain budget, polling `pendingRequests`
     *      for progress.
     *   4. Once no request is in flight, the drain is over. Bun's graceful
     *      stop goes on waiting for any connection that holds no request
     *      (one a client opened and never used, or one whose request has
     *      only partly arrived) until Bun's own idle timeout closes it, so
     *      after a short grace the drain closes those connections itself.
     *      A connection that has sent nothing reaches the server on macOS
     *      only: on Linux, Bun's listener has the operating system hold a
     *      connection back until it carries data, so the server never
     *      holds one, and the operating system resets it when the client
     *      later sends on it.
     *   5. On deadline, with requests still in flight: fan out termination
     *      through the active-request registry — streams are errored and
     *      handlers have their signals aborted — then give the aborted
     *      handlers one short grace to unwind and answer their
     *      still-connected clients.
     *   6. Anything still open after that grace has its connection
     *      force-closed with Bun's `stop(true)`. A handler that ignores its
     *      aborted signal runs on, but it cannot hold shutdown open.
     */
    public async stop(options?: HttpServerStopOptions): Promise<void>
    {
        if (this.server === null)
        {
            return;
        }

        if (this.activeStop !== null)
        {
            return this.activeStop;
        }

        this.activeStop = this.performStop(
            this.server,
            options?.httpDrainTimeoutMs ?? DEFAULT_HTTP_DRAIN_TIMEOUT_MS,
            options?.onDrainProgress
        );

        return this.activeStop;
    }

    /**
     * Whether a drain is (or was) in progress — flipped by `stop()` and
     * reset by `start()`. While true, the fetch closure refuses new work.
     */
    public get isDraining(): boolean
    {
        return this.draining;
    }

    /**
     * How many requests the shutdown-drain registry currently tracks. The
     * ledger must never leak a finished request — every entry untracks
     * when its broker releases — so outside an in-flight request or an
     * open stream this is always zero.
     */
    public get activeRequestCount(): number
    {
        return this.activeRequestRegistry.size;
    }

    /**
     * Requests served to completion since this listener started —
     * buffered responses once handed over, streams once they reach
     * their terminal state, and failed dispatches once their 500 is
     * answered. In-flight requests are `activeRequestCount`, not yet
     * served, and the 503-refused arrivals during a drain are never
     * counted at all. Feeds the instance status file's counters.
     */
    public get requestsServed(): number
    {
        return this.requestsServedCount;
    }

    private async performStop(
        server: ReturnType<typeof Bun.serve>,
        httpDrainTimeoutMs: number,
        onDrainProgress: ((pendingRequests: number) => void) | undefined
    ): Promise<void>
    {
        try
        {
            this.draining = true;

            const endedEventStreams = this.activeRequestRegistry.endEventStreamsForShutdown();

            if (endedEventStreams > 0)
            {
                log().channel("Server").info(
                    `Ended ${endedEventStreams} open event stream(s) for shutdown — clients will reconnect.`
                );
            }

            const inFlightAtStop = server.pendingRequests;

            if (inFlightAtStop > 0)
            {
                log().channel("Server").info(
                    `HTTP server draining — ${inFlightAtStop} request(s) in flight (budget ${httpDrainTimeoutMs}ms).`
                );
            }

            const gracefulStop = server.stop();

            // Side-observer for the one signal the drain has that Bun could not
            // stop the server: `PromiseSettlement.settledWithin` deliberately
            // treats a rejection as "settled", so without this a rejected
            // graceful stop would read as a clean drain and the force path
            // would be skipped, silently abandoning every in-flight request.
            // The original promise keeps its rejection for the waits below,
            // which all attach their own handlers.
            const gracefulStopFailure: { rejected: boolean; reason: unknown } = {
                rejected: false,
                reason: null,
            };

            gracefulStop.catch((stopError: unknown) =>
            {
                gracefulStopFailure.rejected = true;
                gracefulStopFailure.reason = stopError;
            });

            const drainOutcome = await this.awaitDrain(server, gracefulStop, httpDrainTimeoutMs, onDrainProgress);

            if (gracefulStopFailure.rejected === true)
            {
                log().channel("Server").warn(
                    "Bun's graceful stop rejected instead of settling — treating the drain as failed and terminating any in-flight requests.",
                    {
                        error: ThrownValueDescriber.messageOf(gracefulStopFailure.reason),
                    }
                );
            }

            if (drainOutcome === "deadline-reached" || gracefulStopFailure.rejected === true)
            {
                const terminatedCount = this.activeRequestRegistry.endAllForShutdown();

                if (terminatedCount > 0)
                {
                    const terminationCause = gracefulStopFailure.rejected === true
                        ? "the graceful stop rejected"
                        : `the drain budget of ${httpDrainTimeoutMs}ms expired`;

                    log().channel("Server").warn(
                        `Terminated ${terminatedCount} in-flight request(s) — ${terminationCause}.`
                    );
                }

                // The grace comes BEFORE any force. Forcing first would cut
                // every connection the instant the fan-out aborted it, so a
                // drain-killed request that unwinds promptly could never
                // deliver its 503 to the client still waiting on it.
                const outcomeAfterTermination = await this.awaitGracefulStop(
                    server,
                    gracefulStop,
                    HttpServer.FORCE_DRAIN_GRACE_MS
                );

                if (outcomeAfterTermination === "deadline-reached")
                {
                    await this.forceCloseRemainingConnections(server);
                }
                else if (outcomeAfterTermination === "no-request-in-flight")
                {
                    await this.closeConnectionsHoldingNoRequest(server);
                }
            }
            else if (drainOutcome === "no-request-in-flight")
            {
                await this.closeConnectionsHoldingNoRequest(server);
            }
        }
        finally
        {
            // The teardown must survive a throw anywhere above — skipping it
            // would leave `activeStop` memoised as a permanent rejection and
            // the server impossible to stop again. Identity-guarded because
            // `start()` supports restart: a stop still in flight for the OLD
            // server must never null a freshly started listener or wipe the
            // requests it is tracking.
            if (this.server === server)
            {
                this.activeRequestRegistry.clear();
                this.server = null;
            }
        }

        log().channel("Server").info("HTTP server stopped.");
    }

    /**
     * The drain's last resort, for requests still open after the
     * post-termination grace. A handler that ignores its aborted signal
     * cannot be cancelled — JavaScript has no preemption — but its
     * connection can be closed, so the client is released and shutdown
     * moves on; the handler runs on until it finishes, and its response
     * goes nowhere. Bun's forced `stop(true)` closes every remaining
     * connection, and its settlement is awaited only within a short bound.
     */
    private async forceCloseRemainingConnections(server: ReturnType<typeof Bun.serve>): Promise<void>
    {
        log().channel("Server").warn(
            `${server.pendingRequests} request(s) did not finish after the shutdown abort — force-closing their connections.`
        );

        await this.settleForcedStop(server.stop(true));
    }

    /**
     * Ends a drain that has no request left to wait for. Bun's graceful
     * stop is still pending because a connection is open that holds no
     * request, and Bun closes such a connection only at its own idle
     * timeout. Bun's forced `stop(true)` closes it now. Nothing is cut
     * short: no request is in flight, so no response is being written.
     *
     * The settlement of the forced stop is awaited only within a short
     * bound, as for the drain's last resort.
     */
    private async closeConnectionsHoldingNoRequest(server: ReturnType<typeof Bun.serve>): Promise<void>
    {
        log().channel("Server").debug(
            "No request is in flight, but a connection that holds no request is still open — closing it rather than waiting for the idle timeout."
        );

        await this.settleForcedStop(server.stop(true));
    }

    /**
     * Awaits Bun's forced stop within a short bound. A rejected forced
     * stop is reported, never read as "settled" and forgotten, and one
     * that does not settle in time is reported and left behind: a runtime
     * that never settles must not hold shutdown open.
     */
    private async settleForcedStop(forcedStop: Promise<void>): Promise<void>
    {
        // Side-observer for the rejection; the bounded wait below attaches
        // its own handler to the same promise.
        forcedStop.catch((forceStopError: unknown) =>
        {
            log().channel("Server").warn(
                "Bun's forced stop rejected while closing the remaining connections.",
                { error: ThrownValueDescriber.messageOf(forceStopError) }
            );
        });

        const forceCloseSettled = await PromiseSettlement.settledWithin(
            forcedStop,
            HttpServer.FORCE_CLOSE_SETTLE_MS
        );

        if (forceCloseSettled === false)
        {
            log().channel("Server").warn(
                `Bun's forced stop did not settle within ${HttpServer.FORCE_CLOSE_SETTLE_MS}ms — moving on regardless.`
            );
        }
    }

    /**
     * Wait for the graceful stop within the drain budget, reporting the
     * live in-flight count on each poll tick. A budget of `0` reports
     * nothing and waits for nothing: it is the deadline, reached at once.
     * A non-finite budget (`NaN`, `±Infinity`) takes the same no-grace
     * path — the deadline arithmetic needs a finite number to terminate,
     * and `NaN` would even busy-spin the poll (`setTimeout` coerces a
     * `NaN` delay to zero).
     */
    private async awaitDrain(
        server: ReturnType<typeof Bun.serve>,
        gracefulStop: Promise<void>,
        httpDrainTimeoutMs: number,
        onDrainProgress: ((pendingRequests: number) => void) | undefined
    ): Promise<GracefulStopOutcome>
    {
        if (Number.isFinite(httpDrainTimeoutMs) === false || httpDrainTimeoutMs <= 0)
        {
            return "deadline-reached";
        }

        return await this.awaitGracefulStop(server, gracefulStop, httpDrainTimeoutMs, onDrainProgress);
    }

    /**
     * Wait up to `windowMs` for the graceful stop, polling on the drain's
     * cadence, and say how the wait ended (see {@link GracefulStopOutcome}).
     *
     * The wait ends early, as `no-request-in-flight`, when two polls in a
     * row find no request in flight and the graceful stop still pending.
     * What Bun is then waiting on is a connection that holds no request:
     * one a client opened and has sent nothing on, which a browser keeps
     * as a spare (on macOS only, see `stop()`), or one whose request has
     * only partly arrived. Bun closes
     * such a connection only at its own idle timeout, seconds later, so
     * the caller closes it instead. The poll interval between the two
     * looks is what a request whose bytes were already arriving gets to
     * reach the server and be answered `503` first; the last interval of
     * a window is cut short by the window's end.
     *
     * "In flight" is read from both ledgers: Bun's `pendingRequests`,
     * which counts a request until its response has been written out in
     * full, and the active-request registry, which holds a stream until
     * it reaches its terminal state.
     *
     * `onDrainProgress`, when given, is told the live in-flight count on
     * each poll. The drain window passes the caller's observer; the short
     * wait after a deadline's fan-out passes none.
     */
    private async awaitGracefulStop(
        server: ReturnType<typeof Bun.serve>,
        gracefulStop: Promise<void>,
        windowMs: number,
        onDrainProgress?: (pendingRequests: number) => void
    ): Promise<GracefulStopOutcome>
    {
        const deadline = performance.now() + windowMs;
        let noRequestWasInFlightAtLastPoll = this.hasRequestInFlight(server) === false;

        for (;;)
        {
            onDrainProgress?.(server.pendingRequests);

            const remainingMs = deadline - performance.now();

            if (remainingMs <= 0)
            {
                return "deadline-reached";
            }

            const settled = await PromiseSettlement.settledWithin(
                gracefulStop,
                Math.min(HttpServer.DRAIN_POLL_INTERVAL_MS, remainingMs)
            );

            if (settled === true)
            {
                onDrainProgress?.(server.pendingRequests);
                return "settled";
            }

            const noRequestIsInFlight = this.hasRequestInFlight(server) === false;

            if (noRequestIsInFlight === true && noRequestWasInFlightAtLastPoll === true)
            {
                onDrainProgress?.(server.pendingRequests);
                return "no-request-in-flight";
            }

            noRequestWasInFlightAtLastPoll = noRequestIsInFlight;
        }
    }

    private hasRequestInFlight(server: ReturnType<typeof Bun.serve>): boolean
    {
        return server.pendingRequests > 0 || this.activeRequestRegistry.size > 0;
    }

    /**
     * Where a running Vite development server is, for the content
     * security policy of the two responses this server builds without
     * the kernel, or `null` when there is none: no such server is
     * running, the environment is not development, or the server was
     * built with no view renderer.
     */
    private frontEndDevelopmentServerOrigin(): string | null
    {
        return this.viewRenderer === undefined ? null : this.viewRenderer.frontEndDevelopmentServerOrigin();
    }

    /**
     * The actual port the server is listening on. When `start()` was called
     * with port `0`, this is the OS-assigned ephemeral port — the value tests
     * read to learn where to send requests.
     */
    public get boundPort(): number
    {
        // `Server.port` is `number | undefined` in Bun's types (undefined for
        // unix-socket servers). Voltis always binds host:port, so a missing
        // value here means the server has not started yet.
        const port = this.server?.port;

        if (port === undefined)
        {
            throw new Error("Cannot read the bound port before the HTTP server has started.");
        }

        return port;
    }

    public get url(): string
    {
        if (this.server === null)
        {
            throw new Error("Cannot read the server URL before the HTTP server has started.");
        }

        return this.server.url.href;
    }

    /**
     * The transport HARD CEILING for `Bun.serve`'s `maxRequestBodySize`:
     * the global `http.maxBodySize` raised to the largest per-route
     * `.maxBodySize(...)` override, plus a fixed 4 MiB margin. The
     * largest limit keeps a generous upload route admissible at the
     * transport while every route still gets its own effective limit from
     * the kernel.
     *
     * The margin exists because Bun answers a body beyond the ceiling
     * itself, with a terse 413 no hook can reach (verified on 1.4.5): a
     * declared Content-Length over it before the fetch handler runs, and
     * a chunked body once the bytes it has taken off the socket cross it
     * — unless the framework has already responded. Without a margin, a
     * route whose limit IS the ceiling could never answer with the
     * framework's own 413. Bun counts bytes as they leave the socket, so
     * its count runs ahead of a body reader: on 1.4.5 by under 3 MiB,
     * however slow the reader (measured on macOS and Linux, with readers
     * as slow as one chunk per second; a 2 MiB lead was not always
     * enough). 4 MiB clears that with headroom, so the streamed per-chunk
     * cap sees the crossing chunk first.
     * The margin is fixed rather than proportional: a buffered read of a
     * chunked body holds up to the ceiling in memory before its 413.
     *
     * `null` (no `http.maxBodySize` configured — headless boots only)
     * omits the option, leaving Bun's built-in default in charge.
     *
     * Public because it IS the server's queryable contract for what
     * `start()` forwards to Bun — tests assert the derivation here
     * without binding a real listener.
     */
    public resolveBunBodySizeCeiling(): number | null
    {
        if (this.globalMaxBodySize === null)
        {
            return null;
        }

        const largestRouteOverride = this.router.maxConfiguredRouteBodySize();
        const largestBodySizeLimit = largestRouteOverride === null
            ? this.globalMaxBodySize
            : Math.max(this.globalMaxBodySize, largestRouteOverride);

        // Limits are validated as safe integers, so only a limit within the
        // margin of the top of that domain needs the clamp.
        return Math.min(largestBodySizeLimit + HttpServer.TRANSPORT_CEILING_MARGIN_BYTES, Number.MAX_SAFE_INTEGER);
    }
}
