import type { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
import type { AuthUser } from "@voltis/modules/Auth/Types/AuthUser";
import type { RequestAuthBinding } from "@voltis/modules/Http/Auth/Contracts/RequestAuthBinding";
import { AuthUnavailableError } from "@voltis/modules/Http/Auth/Errors/AuthUnavailableError";
import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { RequestConnectionOptions } from "@voltis/modules/Http/HttpRequest";
import { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { MiddlewareIdentity } from "@voltis/modules/Http/Middleware/Types/MiddlewareReference";
import { MediaType } from "@voltis/modules/Http/Enums/MediaType";
import { ResponseAlreadyFinalisedError } from "@voltis/modules/Http/Errors/ResponseAlreadyFinalisedError";
import { NotAcceptableException } from "@voltis/modules/Http/Exceptions/NotAcceptableException";
import { Redirector } from "@voltis/modules/Http/Redirector";
import type { ReferringPagePolicy } from "@voltis/modules/Http/ReferringPagePolicy";
import { RequestAbortBroker } from "@voltis/modules/Http/RequestAbortBroker";
import type { RequestSessionBinding } from "@voltis/modules/Http/Session/Contracts/RequestSessionBinding";
import type { ResponseFinalisedListener } from "@voltis/modules/Http/Types/ResponseFinalisedListener";
import { SessionUnavailableError } from "@voltis/modules/Http/Session/Errors/SessionUnavailableError";
import { ContentSecurityPolicyNonce } from "@voltis/modules/Http/SecurityHeaders/ContentSecurityPolicyNonce";
import type { ResolvedStreamingConfig } from "@voltis/modules/Http/Streaming/Config/StreamingConfig";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { RequestViewRendering } from "@voltis/modules/Http/View/RequestViewRendering";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";

/**
 * Options for {@link Context.create}: the request-connection facts threaded into
 * request construction, plus the optional {@link UrlGenerator} the server resolves
 * once and threads in so the per-request {@link Redirector} (`context.redirect`)
 * can build URLs synchronously, the resolved streaming settings the response's
 * `eventStream()` helper reads its heartbeat default from, the session
 * binding `context.session` reads the request's session through, the auth
 * binding `context.auth` and `context.user` read through, the view
 * renderer the response's `view()` renders through, and whether the
 * configured content security policy uses a nonce, which decides whether a
 * rendered view's tags carry the request's, and what the application's own
 * referrer policy lets `context.redirect.back()` learn of the page a request
 * came from. Omitted in tests and headless boots.
 */
export type ContextOptions = RequestConnectionOptions & {
    readonly urlGenerator?: UrlGenerator | undefined;
    readonly streamingConfig?: ResolvedStreamingConfig | undefined;
    readonly sessionBinding?: RequestSessionBinding | undefined;
    readonly authBinding?: RequestAuthBinding | undefined;
    readonly viewRenderer?: ViewRenderer | undefined;
    readonly contentSecurityPolicyUsesNonce?: boolean | undefined;
    readonly referringPagePolicy?: ReferringPagePolicy | undefined;
};

/**
 * A single representation callback for {@link Context.respondTo}. Returns the
 * (mutated) `context.response`. Only the negotiated callback is invoked, so
 * the others never run — building a representation the client didn't ask for
 * is avoided entirely. May be sync or async.
 */
export type RespondToCallback = () => HttpResponse | Promise<HttpResponse>;

/**
 * The representations a handler can produce, keyed by friendly format name.
 * Insertion order is the server's preference order: an indifferent client
 * (no/`*` Accept) receives the first-listed representation.
 */
export type RespondToMap = {
    json?: RespondToCallback;
    html?: RespondToCallback;
    text?: RespondToCallback;
    xml?: RespondToCallback;
};

interface RespondToEntry
{
    readonly mediaType: string;
    readonly callback: RespondToCallback;
}

export class Context
{
    private readonly requestInstance: HttpRequest;
    private readonly responseInstance: HttpResponse;
    private readonly stateMap: Map<string, unknown>;
    private readonly urlGenerator: UrlGenerator | undefined;
    private readonly sessionBinding: RequestSessionBinding | undefined;
    private readonly authBinding: RequestAuthBinding | undefined;
    private readonly contentSecurityPolicyNonce: ContentSecurityPolicyNonce;
    private readonly referringPagePolicy: ReferringPagePolicy | undefined;
    private redirectorInstance: Redirector | null = null;
    private readonly responseFinalisedListeners: ResponseFinalisedListener[] = [];
    // Flipped by the kernel as it finalises the response, after which no
    // listener can be registered.
    private responseFinalised: boolean = false;
    // Set once by the kernel, before any middleware runs: what lists the
    // middleware that run for this request's route.
    private matchedRouteMiddlewareSource: (() => readonly MiddlewareIdentity[]) | null = null;

    private constructor(
        request: HttpRequest,
        response: HttpResponse,
        urlGenerator: UrlGenerator | undefined,
        sessionBinding: RequestSessionBinding | undefined,
        authBinding: RequestAuthBinding | undefined,
        contentSecurityPolicyNonce: ContentSecurityPolicyNonce,
        referringPagePolicy: ReferringPagePolicy | undefined
    )
    {
        this.requestInstance = request;
        this.responseInstance = response;
        this.stateMap = new Map<string, unknown>();
        this.urlGenerator = urlGenerator;
        this.sessionBinding = sessionBinding;
        this.authBinding = authBinding;
        this.contentSecurityPolicyNonce = contentSecurityPolicyNonce;
        this.referringPagePolicy = referringPagePolicy;
    }

    /**
     * Create a new Context from a Bun Request.
     *
     * The `options` carry the server-observed connection facts, the trusted-proxy
     * resolver, and the input expander (see {@link RequestConnectionOptions}).
     * `options` is required because it carries the mandatory `inputExpander`,
     * which is never defaulted — the server supplies it on real traffic and the
     * test request factories supply it in tests. The other connection facts within
     * `options` are optional and default to their correct values.
     */
    public static create(bunRequest: Request, options: ContextOptions): Context
    {
        // One abort broker per request, shared by BOTH sides of the pair:
        // the request exposes its signal (`request.signal`) and the
        // response's stream machinery aborts it on disconnect. Resolving it
        // here — rather than letting each side default its own — is what
        // makes `stream.signal` and `request.signal` the same instance.
        const abortBroker = options.abortBroker ?? RequestAbortBroker.standalone();

        const request = HttpRequest.fromBunRequest(bunRequest, { ...options, abortBroker: abortBroker });
        // One nonce per request, shared by the context, which the security
        // header stamp reads it from, and by the view rendering, which
        // writes it on tags only when the configured policy uses one.
        const contentSecurityPolicyNonce = new ContentSecurityPolicyNonce();
        const response = new HttpResponse(abortBroker, options.streamingConfig);
        const context = new Context(
            request,
            response,
            options.urlGenerator,
            options.sessionBinding,
            options.authBinding,
            contentSecurityPolicyNonce,
            options.referringPagePolicy
        );

        // Attached once the context exists, because a rendered view reads
        // the request's session through it.
        if (options.viewRenderer !== undefined)
        {
            response.attachViewRendering(new RequestViewRendering(
                options.viewRenderer,
                context,
                options.urlGenerator ?? null,
                options.contentSecurityPolicyUsesNonce === true ? contentSecurityPolicyNonce : null
            ));
        }

        return context;
    }

    /**
     * Get the request instance
     */
    public get request(): HttpRequest
    {
        return this.requestInstance;
    }

    /**
     * Get the response instance
     */
    public get response(): HttpResponse
    {
        return this.responseInstance;
    }

    /**
     * Get the state map for sharing data across middleware
     */
    public get state(): Map<string, unknown>
    {
        return this.stateMap;
    }

    /**
     * Fluent redirect builder for this request — `context.redirect.route(...)`,
     * `.to(...)`, `.back(...)`, `.away(...)`, `.permanent(...)`, with
     * `.with(...)`, `.withErrors(...)` and `.withInput(...)` to flash data to
     * the session first. Lazily constructed, so a request that never
     * redirects pays nothing.
     *
     * Requires a {@link UrlGenerator}, which the server threads in during normal
     * request handling. It is absent only in a headless boot or a hand-built
     * test Context — calling `redirect` there throws a clear error rather than
     * silently producing broken URLs.
     */
    public get redirect(): Redirector
    {
        if (this.urlGenerator === undefined)
        {
            throw new Error(
                "context.redirect is unavailable because no UrlGenerator was provided to this Context " +
                "(headless boot or a hand-built test Context). Resolve UrlGenerator from the container instead."
            );
        }

        if (this.redirectorInstance === null)
        {
            this.redirectorInstance = new Redirector(
                this.responseInstance,
                this.urlGenerator,
                this.requestInstance,
                () => this.session,
                this.referringPagePolicy
            );
        }

        return this.redirectorInstance;
    }

    /**
     * Whether `redirect` can be used: true on every Context the server
     * builds for a request, and false on one built with no `UrlGenerator`,
     * where reading `redirect` throws.
     */
    public canRedirect(): boolean
    {
        return this.urlGenerator !== undefined;
    }

    /**
     * This request's session: the values stored for the visitor, read and
     * written with the typed keys a module declares with
     * `SessionSchema.define()`. A request with no stored session reads as
     * empty.
     *
     * It is there on a route the session middleware runs on. On any other
     * route it throws `SessionNotStartedError`, and on a Context built with
     * no session system, `SessionUnavailableError`. Reading anything from
     * it marks the response as one no shared cache may store.
     */
    public get session(): RequestSession
    {
        if (this.sessionBinding === undefined)
        {
            throw new SessionUnavailableError();
        }

        return this.sessionBinding.sessionFor(this);
    }

    /**
     * Whether this request has a session, so `session` can be read: true
     * on a route the session middleware runs on, once it has run. It
     * reads nothing from the session, so asking leaves the response's
     * caching as it was.
     */
    public hasSession(): boolean
    {
        return this.sessionBinding !== undefined && this.sessionBinding.hasSession(this);
    }

    /**
     * This request's sign-in: who is signed in, and the calls that sign
     * a user in and out. `context.auth.userOrFail()` is the signed-in
     * user or a `401`, and `context.auth.authenticate()` checks an
     * address and password and establishes the session.
     *
     * It is one request's sign-in state, not the user store: `Auth`
     * creates, deletes and finds any user, with no request.
     *
     * It is there on a route in the web group, whose middleware loads
     * the signed-in user. On any other route it throws
     * `AuthNotStartedError`, and on a Context built with no auth
     * system, `AuthUnavailableError`.
     */
    public get auth(): RequestAuth
    {
        if (this.authBinding === undefined)
        {
            throw new AuthUnavailableError("context.auth");
        }

        return this.authBinding.authFor(this);
    }

    /**
     * The user this request acts as, or `null` for a guest: the
     * app's own users row, read-only, without the password hash and the
     * sessions-invalidated stamp. While the signed-in user is signed in
     * as another user, it is that other user. It is read once, by the
     * web group's middleware, as the request arrives.
     *
     * It throws where `auth` throws: on a route outside the web group,
     * and on a Context built with no auth system.
     */
    public get user(): AuthUser | null
    {
        if (this.authBinding === undefined)
        {
            throw new AuthUnavailableError("context.user");
        }

        return this.authBinding.userFor(this);
    }

    /**
     * Whether `auth` and `user` can be read: true on a route in the web
     * group, once its middleware has loaded the signed-in user. It
     * reads nothing.
     */
    public hasAuth(): boolean
    {
        return this.authBinding !== undefined && this.authBinding.hasAuth(this);
    }

    /**
     * This request's content security policy nonce: a random value, made
     * the first time it is read and the same for the rest of the request.
     *
     * When the configured policy holds the `{csp-nonce}` placeholder, the
     * response's policy header carries this value, and so does every
     * `<script>`, `<style>` and stylesheet or module `<link>` tag a view's
     * templates write. Read it here only for HTML built by hand, to write
     * `nonce="…"` on a tag of that kind yourself. Never put it anywhere a
     * visitor's input could be reflected, and never log it.
     */
    public get cspNonce(): string
    {
        return this.contentSecurityPolicyNonce.value;
    }

    /**
     * Have `listener` called once the kernel has finalised this request's
     * response: after the session is saved, the cookies are written and
     * every header is stamped, and before the response is sent. It is
     * given the response the client is sent and how the request ended.
     *
     * This is how middleware learns what a request really came to. A
     * handler that throws unwinds through every middleware before its
     * exception is turned into a response, so code after `await next()`
     * never sees that response; a listener registered here does, with the
     * final status. The request log is written this way.
     *
     * Listeners are called in the order they were registered, each once.
     * They are for reading: the response has been finalised, so a change
     * made to it here may not reach the client. One that throws is logged
     * and does not stop the others or the response.
     *
     * Write a listener as a short, synchronous function, never an async
     * one: the kernel does not wait for an async listener, so what it does
     * after its first `await` runs once the request's scope has ended. Its
     * rejection is still logged, as a safety net. See
     * {@link ResponseFinalisedListener}.
     *
     * @throws ResponseAlreadyFinalisedError when the response has already
     * been finalised, so the listener could never be called.
     */
    public onResponseFinalised(listener: ResponseFinalisedListener): void
    {
        if (this.responseFinalised === true)
        {
            throw new ResponseAlreadyFinalisedError();
        }

        this.responseFinalisedListeners.push(listener);
    }

    /**
     * Framework wiring for the kernel, which calls it once as it finalises
     * the response: ends registration and hands back the listeners to
     * call, in the order they were registered. A second call hands back
     * none, so no listener is ever called twice.
     */
    public closeResponseFinalisedListeners(): readonly ResponseFinalisedListener[]
    {
        this.responseFinalised = true;

        return this.responseFinalisedListeners.splice(0);
    }

    /**
     * Framework wiring for the kernel, which calls it once, before any
     * middleware runs: records what lists the middleware that run for
     * the route this request matched, the global ones and the route's
     * own built stack together. It is given as a function so the list
     * is built only for a request that asks for it.
     *
     * The first record stands. A later call changes nothing, so no code
     * that runs for the request can alter what a framework check reads.
     */
    public recordMatchedRouteMiddleware(listMiddleware: () => readonly MiddlewareIdentity[]): void
    {
        this.matchedRouteMiddlewareSource ??= listMiddleware;
    }

    /**
     * Framework wiring: what identifies each middleware that runs for
     * the route this request matched, a class, or the instance itself
     * for one registered as an object. Empty for a request that matched
     * no route, and on a context the kernel did not handle.
     */
    public matchedRouteMiddleware(): readonly MiddlewareIdentity[]
    {
        return this.matchedRouteMiddlewareSource === null ? [] : this.matchedRouteMiddlewareSource();
    }

    /**
     * This request's id: `request.id`, read from the context. A random
     * UUID the server gave the request, which the response carries as its
     * `X-Request-Id` header and every record logged for the request
     * carries as `requestId`. `null` when `http.requestId.enabled` is off,
     * and on a context built by hand with no id.
     */
    public get requestId(): string | null
    {
        return this.requestInstance.id;
    }

    /**
     * Set a value in the state
     */
    public set<StateType>(key: string, value: StateType): void
    {
        this.stateMap.set(key, value);
    }

    /**
     * Get a value from the state
     */
    public get<StateType>(key: string): StateType | undefined
    {
        return this.stateMap.get(key) as StateType | undefined;
    }

    /**
     * Check if a key exists in the state
     */
    public has(key: string): boolean
    {
        return this.stateMap.has(key);
    }

    /**
     * Delete a value from the state
     */
    public delete(key: string): boolean
    {
        return this.stateMap.delete(key);
    }

    /**
     * Respond with the representation the client most prefers, chosen from the
     * formats this handler can produce. Content negotiation, done declaratively:
     *
     *     return await context.respondTo({
     *         json: () => context.response.json(user),
     *         html: () => context.response.html(renderUserPage(user)),
     *     });
     *
     * The map's key order is the server's preference order. The client's
     * `Accept` header selects which representation runs — and only that one
     * callback is invoked. An indifferent client (no/`*` `Accept`) gets the
     * first-listed representation. A client whose `Accept` matches none of the
     * offered formats raises `NotAcceptableException` (406) — the same status
     * the route-level `produces` gate raises.
     */
    public async respondTo(map: RespondToMap): Promise<HttpResponse>
    {
        const entries = Context.collectRepresentations(map);

        if (entries.length === 0)
        {
            throw new Error(
                "Context.respondTo was called with no representations. Provide at least one of: json, html, text, xml."
            );
        }

        const offered = entries.map((entry) => entry.mediaType);
        const chosen = this.requestInstance.prefers(offered);

        if (chosen === null)
        {
            throw new NotAcceptableException(
                `This resource can only produce: ${offered.join(", ")}.`
            );
        }

        const selected = entries.find((entry) => entry.mediaType === chosen)!;

        const response = await selected.callback();

        // The chosen representation depends on the Accept header, so signal
        // caches that this response varies on it.
        this.responseInstance.vary("Accept");

        return response;
    }

    // Each representation key maps to one or more concrete media types. XML has
    // two interchangeable top-level spellings — `application/xml` and `text/xml`
    // — and `request.acceptsXml()` unions both, so the `xml` representation
    // offers both too. Without this, an `Accept: text/xml` client would be told
    // it accepts XML yet receive a 406 from `respondTo({ xml })`. The negotiated
    // pick may be either spelling; the callback still emits the canonical
    // `application/xml` (via `response.xml`) regardless.
    private static readonly mediaTypesByRepresentationKey: Readonly<Record<keyof RespondToMap, readonly string[]>> = {
        json: [MediaType.Json],
        html: [MediaType.Html],
        text: [MediaType.Text],
        xml: [MediaType.Xml, MediaType.XmlText],
    };

    private static collectRepresentations(map: RespondToMap): RespondToEntry[]
    {
        const entries: RespondToEntry[] = [];

        for (const key of Object.keys(map) as Array<keyof RespondToMap>)
        {
            const callback = map[key];

            if (callback !== undefined)
            {
                for (const mediaType of Context.mediaTypesByRepresentationKey[key])
                {
                    entries.push({ mediaType: mediaType, callback: callback });
                }
            }
        }

        return entries;
    }
}

