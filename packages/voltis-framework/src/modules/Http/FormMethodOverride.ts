import { HttpMethod } from "#voltis/modules/Http/Enums/HttpMethod";

/**
 * Reads the method a submitted HTML form asks to be handled as.
 *
 * A form can send only `GET` and `POST`. A form that has to reach a
 * `PUT`, `PATCH` or `DELETE` route posts to a URL that names the method
 * in its query string, `/articles/1?_method=PUT`, and the request is then
 * handled as that method. It is honoured only when the
 * `http.allowMethodSpoofing` setting is on, which the request decides
 * before it asks here.
 */
export class FormMethodOverride
{
    public static readonly displayName: string = "FormMethodOverride";

    /** Whether an override is honoured when `http.allowMethodSpoofing` is not set. */
    public static readonly ALLOWED_BY_DEFAULT: boolean = false;

    /** The query string parameter a form names the method in. */
    public static readonly QUERY_PARAMETER: string = "_method";

    // The only methods a form may ask for, in either case. No "u" flag,
    // so only the ASCII letters match: a character that merely upper-cases
    // to one of them does not.
    private static readonly OVERRIDABLE_METHOD: RegExp = /^(?:put|patch|delete)$/i;

    /**
     * The method to handle a request as: `sentMethod`, the one the client
     * sent, unless it is `POST` and `rawQueryString` names exactly one
     * `_method`, which is `PUT`, `PATCH` or `DELETE`.
     *
     * A `GET` is never overridden, so following a link can never run a
     * route that changes something. A parameter given twice names no one
     * method, so it is ignored. The query string is read as written, never
     * through the request's expanded query input, so this cannot throw.
     */
    public static resolve(sentMethod: HttpMethod, rawQueryString: string): HttpMethod
    {
        if (sentMethod !== HttpMethod.POST)
        {
            return sentMethod;
        }

        const namedMethods = new URLSearchParams(rawQueryString).getAll(FormMethodOverride.QUERY_PARAMETER);
        const namedMethod = namedMethods[0];

        if (namedMethods.length !== 1 || namedMethod === undefined || FormMethodOverride.OVERRIDABLE_METHOD.test(namedMethod) === false)
        {
            return sentMethod;
        }

        return namedMethod.toUpperCase() as HttpMethod;
    }
}
