import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * The signed-in user's own account. Its routes are behind the auth
 * group, so a visitor who is not signed in never reaches an action
 * here.
 */
export class UserControllerDefinition extends Controller
{
    public static readonly displayName: string = 'UserController';

    /** How often the activity stream sends a pulse, in milliseconds. */
    private static readonly ACTIVITY_PULSE_MS: number = 5_000;

    /** Who is signed in. The web group's middleware loaded them as the request arrived. */
    public async current(context: Context): Promise<HttpResponse>
    {
        return context.response.json(UserResource.make(context.auth.userOrFail()));
    }

    /**
     * A stream of events for the signed-in user, which a page keeps
     * open with an EventSource. The user is read before the stream
     * starts and is readable inside it, where the session is not.
     *
     * The framework ends the stream when the user's session ends: at
     * once when they sign out on this server, and within
     * `auth.streams.recheckInterval` when it ends another way. The
     * browser then reconnects, is answered with a 401, and stops.
     */
    public async activity(context: Context): Promise<HttpResponse>
    {
        const user = context.auth.userOrFail();

        return context.response.eventStream(async (stream) =>
        {
            await stream.send({ userId: user.id, signedInAs: context.auth.isImpersonating }, { event: 'connected' });

            while (stream.signal.aborted === false)
            {
                await Bun.sleep(UserControllerDefinition.ACTIVITY_PULSE_MS);

                if (stream.signal.aborted === false)
                {
                    await stream.send({ userId: user.id }, { event: 'pulse' });
                }
            }
        });
    }
}

export const UserController = bindController(UserControllerDefinition);
