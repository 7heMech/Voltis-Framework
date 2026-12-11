import type { HttpRequest } from "#voltis/modules/Http/HttpRequest";
import { ReferrerPolicy } from "#voltis/modules/Http/SecurityHeaders/Enums/ReferrerPolicy";
import { log } from "#voltis/modules/Logging/Helpers/log";

/**
 * What the application's own `Referrer-Policy` lets a browser say about
 * the page a request came from, for `context.redirect.back()`, which
 * reads that page from the `Referer` header.
 *
 * Under `no-referrer`, `origin` and `strict-origin` a browser leaves the
 * path out of the header, or sends no header, even between the
 * application's own pages. `back()` then cannot know the page, and goes
 * to its fallback. The server builds one instance when it starts and
 * every request shares it, so the warning about that is logged once for
 * the life of the server process, the first time a redirect is affected,
 * and never for an application that redirects nobody back.
 */
export class ReferringPagePolicy
{
    public static readonly displayName: string = "ReferringPagePolicy";

    // The policies under which a browser leaves the path out of the
    // `Referer` header it sends to the application's own pages.
    private static readonly POLICIES_HIDING_OWN_PATHS: ReadonlySet<string> = new Set<string>([
        ReferrerPolicy.NoReferrer,
        ReferrerPolicy.Origin,
        ReferrerPolicy.StrictOrigin,
    ]);

    private readonly referrerPolicy: string | null;
    private hasWarnedOfHiddenPaths: boolean = false;

    /**
     * `referrerPolicy` is the `Referrer-Policy` value the application
     * stamps on its responses, or `null` when it stamps none and the
     * browser's own default applies, which keeps the path for the
     * application's own pages.
     */
    public constructor(referrerPolicy: string | null)
    {
        this.referrerPolicy = referrerPolicy;
    }

    /**
     * Whether a browser following the application's policy leaves the
     * path out of the `Referer` it sends to the application's own pages.
     * A `Referer` naming only the application's address then stands for
     * any page, not for the home page.
     */
    public get hidesOwnPaths(): boolean
    {
        return this.referrerPolicy !== null && ReferringPagePolicy.POLICIES_HIDING_OWN_PATHS.has(this.referrerPolicy);
    }

    /**
     * Called when a redirect back went to its fallback because the
     * `Referer` named no page while the policy hides paths. Logs the
     * warning the first time, and nothing after.
     */
    public warnThatBackHadNoPage(request: HttpRequest): void
    {
        if (this.hasWarnedOfHiddenPaths)
        {
            return;
        }

        this.hasWarnedOfHiddenPaths = true;

        log().channel("HTTP").warn(
            "context.redirect.back() could not tell which page a request came from, and went to its fallback path. " +
            `'http.securityHeaders.referrerPolicy' is '${String(this.referrerPolicy)}', under which a browser does not ` +
            "send the path of the page a request came from, even between this application's own pages. While that " +
            "policy is set, every back(), and the redirect back to a form that failed validation, goes to its " +
            "fallback and never to the form. Use 'same-origin' or 'strict-origin-when-cross-origin', which keep the " +
            "path for the application's own pages. This warning is logged once for the life of this server process, " +
            "until it restarts.",
            { method: request.method, path: request.path, referrerPolicy: this.referrerPolicy }
        );
    }
}
