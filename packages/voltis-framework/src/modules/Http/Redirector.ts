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
 * `app.url`); `away` is the explicit escape hatch for off-site URLs, kept
 * separate so "redirect within my app" and "redirect off-site" read distinctly
 * at the call site. `back()` is intentionally absent until the session module
 * lands (it needs a stored previous URL).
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

    public to(path: string, status: HttpStatus = HttpStatus.FOUND): HttpResponse
    {
        return this.response.redirect(this.urlGenerator.to(path), status);
    }

    public route(
        name: string,
        parameters?: RouteParameterMap,
        status: HttpStatus = HttpStatus.FOUND
    ): HttpResponse
    {
        return this.response.redirect(this.urlGenerator.route(name, parameters), status);
    }

    public away(url: string, status: HttpStatus = HttpStatus.FOUND): HttpResponse
    {
        return this.response.redirect(url, status);
    }

    public permanent(path: string): HttpResponse
    {
        return this.to(path, HttpStatus.MOVED_PERMANENTLY);
    }
}
