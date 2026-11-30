import { LocalPathRule } from "@voltis/modules/Auth/Internal/LocalPathRule";
import { RequestAuth } from "@voltis/modules/Auth/RequestAuth";
import type { Context } from "@voltis/modules/Http/Context";
import { HttpMethod } from "@voltis/modules/Http/Enums/HttpMethod";
import { HttpStatus } from "@voltis/modules/Http/Enums/HttpStatus";
import { UnauthorisedException } from "@voltis/modules/Http/Exceptions/UnauthorisedException";
import type { HttpResponse } from "@voltis/modules/Http/HttpResponse";

/**
 * Answers a guest who asked for something that needs a signed-in user,
 * by what asked:
 *
 * - **a script** gets a `401`, as `UnauthorisedException`, and is
 *   never redirected;
 * - **a browser asking for a page** is sent to the app's sign-in page,
 *   with a `303`.
 *
 * For a `GET`, the redirect's address carries the page the guest asked
 * for, as `next`, so the app can send them on once they have signed in.
 * Only a path inside the app is carried: one that is not is left out,
 * and the guest is simply sent to the sign-in page.
 */
export class GuestRefusal
{
    public static readonly displayName: string = "GuestRefusal";

    public constructor(private readonly signInPagePath: string) {}

    public refuse(context: Context): HttpResponse
    {
        if (context.request.wantsHtml() === false)
        {
            throw new UnauthorisedException();
        }

        return context.redirect.to(this.signInAddressFor(context), HttpStatus.SEE_OTHER);
    }

    private signInAddressFor(context: Context): string
    {
        const askedFor = context.request.pathWithQueryString;

        if (context.request.method !== HttpMethod.GET || LocalPathRule.accepts(askedFor) === false)
        {
            return this.signInPagePath;
        }

        const separator = this.signInPagePath.includes("?") ? "&" : "?";

        return `${this.signInPagePath}${separator}${RequestAuth.INTENDED_PATH_PARAMETER}=${encodeURIComponent(askedFor)}`;
    }
}
