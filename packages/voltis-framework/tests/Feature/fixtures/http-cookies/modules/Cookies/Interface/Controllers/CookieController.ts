import { Context, Controller, Cookie, HttpResponse, bindController } from "@voltis/modules/Http/main";

/**
 * Drives the cookie feature suite. Each action exercises one leg of the
 * assembled cookie surface end to end over a real socket: queuing a cookie on
 * the response (default-encrypted, explicitly signed, or plain/excepted),
 * expiring one, and reading inbound cookies back through the request's
 * decrypt / verify path.
 *
 * The read actions return a JSON shape that makes the resolved value (or its
 * absence) directly assertable — `{ value: string | null }` — so a tampered
 * or undecryptable cookie surfaces as `null` rather than a 500.
 */
export class CookieControllerDefinition extends Controller
{
    // Queue a default cookie: Auto protection, which the manager encrypts for a
    // non-excepted name. The wire value must NOT be the plaintext "v".
    public setSession(context: Context): HttpResponse
    {
        return context.response.cookie("session", "v").json({ ok: true });
    }

    // Read the inbound `session` cookie back through the request's decrypt path.
    public readSession(context: Context): Promise<HttpResponse>
    {
        return this.respondWithResolvedValue(context, context.request.cookie("session"));
    }

    // Queue an explicitly signed cookie: value stays readable but carries a MAC.
    public setSigned(context: Context): HttpResponse
    {
        return context.response.cookie(Cookie.create("flag", "on").signed()).json({ ok: true });
    }

    // Read the inbound signed cookie back through the request's verify path.
    public readSigned(context: Context): Promise<HttpResponse>
    {
        return this.respondWithResolvedValue(context, context.request.signedCookie("flag"));
    }

    // Queue a cookie whose name is in the `except` list, so its Auto protection
    // resolves to Plain — written verbatim on the wire.
    public setPlain(context: Context): HttpResponse
    {
        return context.response.cookie("XSRF-TOKEN", "csrf-123").json({ ok: true });
    }

    // Read the inbound excepted cookie back — it resolves raw, no decryption.
    public readPlain(context: Context): Promise<HttpResponse>
    {
        return this.respondWithResolvedValue(context, context.request.cookie("XSRF-TOKEN"));
    }

    // Queue the `session` cookie for deletion — a plain, empty cookie with
    // Max-Age=0.
    public expireSession(context: Context): HttpResponse
    {
        return context.response.expireCookie("session").json({ ok: true });
    }

    private async respondWithResolvedValue(
        context: Context,
        pending: Promise<string | undefined>
    ): Promise<HttpResponse>
    {
        const resolved = await pending;

        return context.response.json({ value: resolved ?? null });
    }
}

export const CookieController = bindController(CookieControllerDefinition);
