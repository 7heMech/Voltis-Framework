import type { ServiceContainer } from "@voltis/modules/Container/ServiceContainer";
import type { ServiceConstructor } from "@voltis/modules/Container/Types/ServiceConstructor";
import type { Context } from "@voltis/modules/Http/Context";
import { SessionLifecycle } from "@voltis/modules/Session/SessionLifecycle";

/**
 * What the Auth module asks of the session system for one request's
 * session, beyond what `context.session` offers application code: its
 * lock, an ending that applies only to the session as the request
 * loaded it, and a new ID and CSRF token without a change of user.
 *
 * The two are used together so that a request never ends a session
 * while another request of the same session is changing what it was
 * judged by. A change of password takes the lock before it writes, and
 * the loader's ending of an out-of-date session leaves a locked or
 * replaced session alone.
 *
 * It reaches the session lifecycle through the container when it is
 * first needed. In a kernel with no Session module nobody is signed in,
 * so there is no session to lock or end, and both calls do nothing.
 */
export class RequestSessionControl
{
    public static readonly displayName: string = "RequestSessionControl";

    public constructor(private readonly container: ServiceContainer) {}

    /**
     * Takes the lock of the request's session, which the request then
     * holds until its session is saved. It waits while another request
     * holds the lock, and is refused with a 503 when the wait outlasts
     * `session.lock.wait`. A session that is not stored yet has no row
     * to lock, and no other request can hold it.
     */
    public async takeLock(context: Context): Promise<void>
    {
        const lifecycle = await this.sessionLifecycle();

        if (lifecycle !== null)
        {
            await lifecycle.lock(context);
        }
    }

    /**
     * Ends the request's session because it is out of date: the request
     * goes on with an empty session, and the stored row is deleted at
     * the save unless another request has given the session a new ID
     * or holds its lock.
     */
    public async invalidateUnlessReplacedOrLocked(context: Context): Promise<void>
    {
        const lifecycle = await this.sessionLifecycle();

        if (lifecycle !== null)
        {
            lifecycle.invalidateUnlessReplacedOrLocked(context);
        }
    }

    /**
     * Gives the request's session a new ID and a new CSRF token, and
     * keeps its user: what starting and stopping an impersonation do,
     * so the ID and the token a page held before never go on working
     * after.
     */
    public async replaceIdAndCsrfToken(context: Context): Promise<void>
    {
        const lifecycle = await this.sessionLifecycle();

        if (lifecycle !== null)
        {
            lifecycle.replaceIdAndCsrfToken(context);
        }
    }

    private async sessionLifecycle(): Promise<SessionLifecycle | null>
    {
        // The container only uses this class as a lookup token and never
        // calls `new` on it; the cast bridges the strict variance on the
        // constructor signature.
        const lifecycleToken = SessionLifecycle as unknown as ServiceConstructor<SessionLifecycle>;

        return this.container.has(lifecycleToken) ? await this.container.resolve(lifecycleToken) : null;
    }
}
