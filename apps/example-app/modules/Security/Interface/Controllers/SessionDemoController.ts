import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { SessionManager } from 'voltis/session';

import { DemoSession } from '@modules/Security/Interface/Session/DemoSession';
import { SessionDeviceResource } from '@modules/Security/Interface/Resources/SessionDeviceResource';
import { NoticeSession } from '@shared/Interface/Session/NoticeSession';

/**
 * Worked examples of the session, on the routes under `/security/session`.
 * They need a database with the session table installed
 * (`bun voltis session:install-table`), and a client that keeps cookies:
 * `curl -c jar -b jar ...`.
 *
 * The routes are in the web group, so each `POST` must carry the
 * session's CSRF token. A page gets it from csrfInputField() or
 * csrfMetaTag(). With `curl`, read `csrfToken` from the `GET` and send
 * it back in a header:
 *
 *     curl -c jar -b jar http://127.0.0.1:8080/security/session
 *     curl -c jar -b jar -X POST -H "X-CSRF-Token: <csrfToken>" http://127.0.0.1:8080/security/session/notice
 *
 * Every answer also carries the current token in its own
 * `X-CSRF-Token` header.
 *
 * A user signs in and out through the Users module's routes
 * (`POST /action/users/sign-in`). The device routes here are behind the
 * auth group, so they answer a signed-in user only.
 */
export class SessionDemoControllerDefinition extends Controller
{
    public static readonly displayName: string = 'SessionDemoController';

    public constructor(private readonly sessions: SessionManager)
    {
        super();
    }

    /**
     * Counts the visitor's page views, which stores the session on the
     * first one, and shows the notice the last redirect flashed. It also
     * answers the session's CSRF token, for a client with no page to
     * read it from.
     */
    public async show(context: Context): Promise<HttpResponse>
    {
        const session = context.session;
        const pageViews = (session.get(DemoSession.pageViews) ?? 0) + 1;

        session.put(DemoSession.pageViews, pageViews);

        return context.response.json({
            notice: session.get(NoticeSession.status) ?? null,
            pageViews: pageViews,
            sessionId: session.id,
            userId: session.userId,
            device: session.device,
            csrfToken: session.csrfToken(),
        });
    }

    /** Flashes a notice and goes back to the page the request came from. */
    public async flashNotice(context: Context): Promise<HttpResponse>
    {
        return context.redirect
            .with(NoticeSession.status, 'This notice was flashed by the request before.')
            .back({ fallback: '/security/session' });
    }

    /** The signed-in user's devices: one session per browser they signed in on. */
    public async devices(context: Context): Promise<HttpResponse>
    {
        const userId = context.auth.userOrFail().id;

        return context.response.json({
            currentSessionId: context.session.id,
            devices: SessionDeviceResource.collection(await this.sessions.listForUser(userId)),
        });
    }

    /**
     * Signs one device out. The id comes from the request, and only a
     * session of the signed-in user is ever revoked.
     */
    public async revokeDevice(context: Context): Promise<HttpResponse>
    {
        const userId = context.auth.userOrFail().id;
        const revocation = await this.sessions.revokeForUser(userId, context.request.param('session') ?? '');

        return context.response.json({ outcome: revocation.outcome });
    }

    /** Signs every other device out, keeping this one. */
    public async revokeOtherDevices(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ revokedCount: await context.session.revokeOthers() });
    }
}

export const SessionDemoController = bindController(SessionDemoControllerDefinition);
