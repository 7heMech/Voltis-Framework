import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import { ReferringPagePolicy } from "@voltis/modules/Http/ReferringPagePolicy";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import type { RouteParameterMap } from "@voltis/modules/Http/Routing/Types/RouteParameterMap";
import type { RequestSession } from "@voltis/modules/Session/RequestSession";
import type { SessionKey } from "@voltis/modules/Session/SessionKey";
import type { ErrorBag } from "@voltis/modules/Validation/ErrorBag";

/**
 * Fluent redirect builder reached via `context.redirect`. Each method configures
 * the request's `HttpResponse` with a redirect status and `Location`, returning
 * it so a handler can `return context.redirect.route(...)` directly.
 *
 *     return context.redirect.route("users.show", { id: user.id });
 *     return context.redirect.to("/dashboard");
 *     return context.redirect.back({ fallback: "/cart" });
 *     return context.redirect.away("https://example.com");
 *
 * `to` / `route` resolve through the {@link UrlGenerator} (same-origin, against
 * `app.url`, so they are safe to hand user-supplied input); `away` is the
 * explicit escape hatch for off-site URLs, kept separate so "redirect within my
 * app" and "redirect off-site" read distinctly at the call site — and because
 * `away` writes its URL verbatim, it must be given only trusted URLs, never
 * unvalidated request input. `back` returns the visitor to the page the
 * request came from, read from its `Referer` header and followed only when
 * that page is this application's own.
 *
 * `with`, `withErrors` and `withInput` flash data to the session for the
 * request the redirect leads to, and return the redirector, so they chain
 * ahead of any of the methods above:
 *
 *     return context.redirect.withErrors(errors).withInput(input).back();
 *
 * They need a session, so they throw what `context.session` throws on a
 * route with no session middleware. `back` needs none.
 */
export class Redirector
{
    public static readonly displayName: string = "Redirector";

    private readonly response: HttpResponse;
    private readonly urlGenerator: UrlGenerator;
    private readonly request: HttpRequest;
    private readonly readSession: () => RequestSession;
    private readonly referringPagePolicy: ReferringPagePolicy;

    /**
     * `readSession` hands over the request's session when a flash helper is
     * used, and throws when the request has none. It is read lazily, so a
     * redirect that flashes nothing never touches the session.
     *
     * `referringPagePolicy` is what the application's own `Referrer-Policy`
     * lets a browser say about the page a request came from, which `back`
     * reads. The server builds one for the running application; without
     * one, a policy that keeps the path is assumed.
     */
    public constructor(
        response: HttpResponse,
        urlGenerator: UrlGenerator,
        request: HttpRequest,
        readSession: () => RequestSession,
        referringPagePolicy: ReferringPagePolicy = new ReferringPagePolicy(null)
    )
    {
        this.response = response;
        this.urlGenerator = urlGenerator;
        this.request = request;
        this.readSession = readSession;
        this.referringPagePolicy = referringPagePolicy;
    }

    /**
     * Redirect to a same-origin path, built against `app.url`. The path is
     * coerced to stay on this origin, so it is safe to pass user-supplied input.
     * For an off-site URL use {@link away}.
     */
    public to(path: string, status: HttpStatus = HttpStatus.FOUND): HttpResponse
    {
        return this.response.redirect(this.urlGenerator.to(path), status);
    }

    /**
     * Redirect to a named route, built against `app.url`. Same-origin by
     * construction, so it is safe to pass user-supplied parameters.
     */
    public route(
        name: string,
        parameters?: RouteParameterMap,
        status: HttpStatus = HttpStatus.FOUND
    ): HttpResponse
    {
        return this.response.redirect(this.urlGenerator.route(name, parameters), status);
    }

    /**
     * Redirect to an explicit OFF-SITE URL, written to the `Location` header
     * verbatim.
     *
     * SECURITY: unlike {@link to} / {@link route} — which are same-origin by
     * construction (always built against `app.url`) — `away` does not validate
     * or coerce its argument. Passing unvalidated request input here is a
     * textbook open redirect (OWASP A01). Only ever pass a URL you trust: a
     * configured destination, or a value checked against an allow-list.
     */
    public away(url: string, status: HttpStatus = HttpStatus.FOUND): HttpResponse
    {
        return this.response.redirect(url, status);
    }

    /**
     * Like {@link to}, but with a permanent `301` status — same-origin and
     * equally safe to pass user-supplied input.
     */
    public permanent(path: string): HttpResponse
    {
        return this.to(path, HttpStatus.MOVED_PERMANENTLY);
    }

    /**
     * Redirect to the page the request came from, as its `Referer` header
     * names it, or to `options.fallback` (`/` when none is given).
     *
     * The header is the client's to set, so it is followed only when it
     * names a page of this application: its origin is the one `to` and
     * `route` build against, or, where a trusted-hosts allowlist is
     * configured, the request's own allowlisted host. Its path is then
     * rebuilt through {@link to}, as the fallback is, so the `Location` is
     * same-origin by construction and this cannot be turned into a
     * redirect off-site.
     *
     * A `Referer` naming the request's own URL is not followed when the
     * browser would answer the redirect by sending the same request
     * again, which would loop. That depends on the method that was sent
     * and on the status: a `GET` or `HEAD` is always sent again; a `POST`
     * is sent again after a `307` or `308`, and becomes a `GET` after a
     * `301`, `302` or `303`; any other method becomes a `GET` only after
     * a `303`. So a form that posts to the URL it was served from is sent
     * back to that form by the default `302`, and a `PUT`, `PATCH` or
     * `DELETE` by `status: 303`.
     *
     * Where the application's own `Referrer-Policy` has browsers leave
     * the path out of the header, a `Referer` naming only the
     * application's address names no page, so the fallback is used, and
     * the first redirect that happens to logs a warning.
     */
    public back(options?: { readonly fallback?: string; readonly status?: HttpStatus }): HttpResponse
    {
        const status = options?.status ?? HttpStatus.FOUND;
        const referringPage = this.readReferringPage(status);

        if (referringPage.outcome === "usable")
        {
            return this.to(referringPage.pathWithQueryString, status);
        }

        if (referringPage.reason === "names-no-page" && this.referringPagePolicy.hidesOwnPaths)
        {
            this.referringPagePolicy.warnThatBackHadNoPage(this.request);
        }

        return this.to(options?.fallback ?? "/", status);
    }

    /**
     * Flash `value` under `key` for the request the redirect leads to,
     * which reads it with `context.session.get(key)`. The value's type is
     * taken from the key alone, as the session's `put()` takes it.
     */
    public with<ValueType>(key: SessionKey<ValueType>, value: NoInfer<ValueType>): this
    {
        this.readSession().flash(key, value);

        return this;
    }

    /**
     * Flash validation errors for the request the redirect leads to, which
     * reads them with `context.session.errors()`. Takes an error bag, or
     * messages by field.
     */
    public withErrors(errors: ErrorBag | Readonly<Record<string, readonly string[]>>): this
    {
        this.readSession().flashErrors(errors);

        return this;
    }

    /**
     * Flash a request's input for the request the redirect leads to, which
     * reads it with `context.session.oldInput()`, to fill a form in again.
     * Password fields and uploaded files are left out. The input is passed
     * in because reading a request's body is asynchronous and a redirect
     * is not: `withInput(await context.request.body.all())`.
     */
    public withInput(input: Readonly<Record<string, unknown>>): this
    {
        this.readSession().flashInput(input);

        return this;
    }

    /**
     * The page the `Referer` header names, as a path and query string of
     * this application, or why the header cannot be followed: it names no
     * page (there is no header, or it holds only the application's
     * address under a policy that hides paths), it does not name a page
     * of this application, or following it would loop.
     */
    private readReferringPage(status: HttpStatus):
        | { readonly outcome: "usable"; readonly pathWithQueryString: string }
        | { readonly outcome: "unusable"; readonly reason: "names-no-page" | "not-this-application" | "would-loop" }
    {
        const referer = this.request.header("Referer");

        if (referer === null)
        {
            return { outcome: "unusable", reason: "names-no-page" };
        }

        if (URL.canParse(referer) === false)
        {
            return { outcome: "unusable", reason: "not-this-application" };
        }

        const referringUrl = new URL(referer);
        const isHttp = referringUrl.protocol === "http:" || referringUrl.protocol === "https:";

        if (isHttp === false || this.isOwnOrigin(referringUrl) === false)
        {
            return { outcome: "unusable", reason: "not-this-application" };
        }

        const pathWithQueryString = `${referringUrl.pathname}${referringUrl.search}`;

        if (this.referringPagePolicy.hidesOwnPaths && pathWithQueryString === "/")
        {
            return { outcome: "unusable", reason: "names-no-page" };
        }

        if (pathWithQueryString === this.request.pathWithQueryString && this.browserRepeatsRequestAfter(status))
        {
            return { outcome: "unusable", reason: "would-loop" };
        }

        return { outcome: "usable", pathWithQueryString: pathWithQueryString };
    }

    /**
     * Whether a browser answers a redirect of this request, with `status`,
     * by sending the same method again, as the Fetch standard has it: a
     * `303` turns every method but `GET` and `HEAD` into a `GET`, a `301`
     * or `302` turns a `POST` into a `GET`, and nothing else changes the
     * method. It goes by the method that was sent, since that is the one
     * the browser holds: a form's `POST` handled as a `PUT` is still a
     * `POST` to the browser.
     */
    private browserRepeatsRequestAfter(status: HttpStatus): boolean
    {
        const sentMethod = this.request.sentMethod;

        if (sentMethod === HttpMethod.GET || sentMethod === HttpMethod.HEAD)
        {
            return true;
        }

        if (status === HttpStatus.SEE_OTHER)
        {
            return false;
        }

        if (status === HttpStatus.MOVED_PERMANENTLY || status === HttpStatus.FOUND)
        {
            return sentMethod !== HttpMethod.POST;
        }

        return true;
    }

    /**
     * Whether `url` is on this application's origin: the origin every URL
     * the generator builds is on, or the request's own host and scheme
     * where a trusted-hosts allowlist has already vouched for that host.
     */
    private isOwnOrigin(url: URL): boolean
    {
        if (url.origin === new URL(this.urlGenerator.to("/")).origin)
        {
            return true;
        }

        const trustedHost = this.request.tryTrustedHost();

        return trustedHost.ok === true
            && url.protocol === `${this.request.scheme()}:`
            && url.hostname === trustedHost.value;
    }
}
