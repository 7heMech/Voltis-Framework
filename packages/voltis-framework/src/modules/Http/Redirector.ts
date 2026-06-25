import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import type { RouteParameterMap } from "@voltis/modules/Http/Routing/Types/RouteParameterMap";

/**
 * Fluent redirect builder reached via `context.redirect`. Each method configures
 * the request's `HttpResponse` with a redirect status and `Location`, returning
 * it so a handler can `return context.redirect.route(...)` directly.
 *
 *     return context.redirect.route("users.show", { id: user.id });
 *     return context.redirect.to("/dashboard");
 *     return context.redirect.away("https://example.com");
 *
 * `to` / `route` resolve through the {@link UrlGenerator} (same-origin, against
 * `app.url`, so they are safe to hand user-supplied input); `away` is the
 * explicit escape hatch for off-site URLs, kept separate so "redirect within my
 * app" and "redirect off-site" read distinctly at the call site — and because
 * `away` writes its URL verbatim, it must be given only trusted URLs, never
 * unvalidated request input. `back()` is intentionally absent until the session
 * module lands (it needs a stored previous URL).
 */
export class Redirector
{
    private readonly response: HttpResponse;
    private readonly urlGenerator: UrlGenerator;

    public constructor(response: HttpResponse, urlGenerator: UrlGenerator)
    {
        this.response = response;
        this.urlGenerator = urlGenerator;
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
}
