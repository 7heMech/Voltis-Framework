import type { Instant } from "@voltis/modules/DateTime/Instant";
import type { RouteParameterMap } from "@voltis/modules/Http/Routing/Types/RouteParameterMap";
import type { UrlGenerator } from "@voltis/modules/Http/Url/UrlGenerator";
import { MailHelperUnavailableError } from "@voltis/modules/Mail/Errors/MailHelperUnavailableError";

/**
 * Builds the links a mail carries, for the helpers of a mail class and a
 * mail view.
 *
 * Every link is a full URL on the app's own address (`app.url`). An inbox
 * has no page for a path to be read against, so a mail's links have no
 * path-only form, and the address is never taken from a request, since a
 * mail is often built with no request at all.
 *
 * It stands over the app's `UrlGenerator`, which the HTTP module
 * registers. An app with no HTTP module has no routes and no address to
 * build on, and each helper says so.
 */
export class MailLinks
{
    public static readonly displayName: string = "MailLinks";

    public constructor(private readonly urlGenerator: UrlGenerator | null) {}

    public route(name: string, parameters?: RouteParameterMap): string
    {
        return this.requireUrlGenerator("route").route(name, parameters, { absolute: true });
    }

    public url(path: string, query?: RouteParameterMap): string
    {
        return this.requireUrlGenerator("url").to(path, query, { absolute: true });
    }

    public signedRoute(name: string, parameters?: RouteParameterMap): string
    {
        return this.requireUrlGenerator("signedRoute").signedRoute(name, parameters, { absolute: true });
    }

    public temporarySignedRoute(name: string, expiresAt: Instant, parameters?: RouteParameterMap): string
    {
        return this.requireUrlGenerator("temporarySignedRoute")
            .temporarySignedRoute(name, expiresAt, parameters, { absolute: true });
    }

    private requireUrlGenerator(helperName: string): UrlGenerator
    {
        if (this.urlGenerator === null)
        {
            throw new MailHelperUnavailableError(
                helperName,
                "this app has no HTTP module, which is what knows the app's routes and its address, so there is nothing " +
                "to build a link with."
            );
        }

        return this.urlGenerator;
    }
}
