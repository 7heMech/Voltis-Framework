import { Auth } from 'voltis/auth';
import { ApplicationEnvironment, config } from 'voltis/config';
import { Clock } from 'voltis/datetime';
import { Context, Controller, HttpResponse, bindController } from 'voltis/http';
import { ChangePasswordRequest } from '@modules/Users/Interface/Requests/ChangePasswordRequest';
import type { AuthSetupJson } from '@modules/Users/Interface/Resources/AuthSetupJson';
import { AuthSetupResource } from '@modules/Users/Interface/Resources/AuthSetupResource';
import type { CurrentUserJson } from '@modules/Users/Interface/Resources/CurrentUserJson';
import type { ImpersonationJson } from '@modules/Users/Interface/Resources/ImpersonationJson';
import { UserResource } from '@modules/Users/Interface/Resources/UserResource';

/**
 * What every page asks first, whether sign-in is set up and who is
 * signed in, and the signed-in user's own account.
 */
export class UserControllerDefinition extends Controller
{
    public static readonly displayName: string = 'UserController';

    /** How often the activity stream sends a pulse, in milliseconds. */
    private static readonly ACTIVITY_PULSE_MS: number = 5_000;

    /**
     * Whether the app's sign-in is set up, which a page asks before it
     * asks anything else. Its route is outside the web group, so it
     * answers while the app has no database and no session table.
     *
     * Outside production it names each thing that is missing, with the
     * command that puts it right, for the set-up page. In production it
     * says only yes or no: a table's or a column's name is nothing a
     * visitor should be told.
     */
    public async setup(context: Context): Promise<HttpResponse>
    {
        const status = await Auth.installationStatus();
        const isProduction = config.getOrFail<string>('app.environment') === ApplicationEnvironment.PRODUCTION;

        const setup: AuthSetupJson = isProduction
            ? { installed: status.installed, steps: [] }
            : AuthSetupResource.make(status);

        return context.response.json(setup);
    }

    /**
     * Who the page's requests act as: the signed-in user, or null for a
     * visitor who is not signed in. The web group's middleware loaded
     * them as the request arrived. While an admin is signed in as
     * another user, `user` is that other user, and `impersonation` says
     * who the admin is and how long is left.
     */
    public async current(context: Context): Promise<HttpResponse>
    {
        const currentUser: CurrentUserJson = {
            user: UserResource.make(context.user),
            impersonation: UserControllerDefinition.impersonationOf(context),
        };

        return context.response.json(currentUser);
    }

    /**
     * The profile page's "change my password" form posts here. The
     * user's other devices are signed out, and this one stays signed
     * in. A wrong current password is answered as a failed check of
     * that field.
     */
    public async changePassword(context: Context): Promise<HttpResponse>
    {
        const input = await context.request.validate(ChangePasswordRequest);

        await context.auth.changePassword({ currentPassword: input.currentPassword, password: input.password });

        return context.response.noContent();
    }

    /**
     * What the page only a verified address can see reads. Its route is
     * behind RequireVerifiedEmailMiddleware, so a signed-in user whose
     * address is not verified never reaches this: their request is
     * answered with a 403 whose code is `email_unverified`.
     */
    public async verifiedOnly(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ email: context.auth.userOrFail().email });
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

    /**
     * The admin who is signed in as the request's user, with the time
     * left, or null when nobody is. The time left is worked out here,
     * against the server's clock, and sent as a number of seconds.
     */
    private static impersonationOf(context: Context): ImpersonationJson | null
    {
        const impersonator = context.auth.impersonator;
        const endsAt = context.auth.impersonationEndsAt;

        if (impersonator === null || endsAt === null)
        {
            return null;
        }

        const millisecondsLeft = endsAt.toEpochMilliseconds() - Clock.now().toEpochMilliseconds();

        return {
            impersonator: UserResource.make(impersonator),
            secondsLeft: Math.max(0, Math.ceil(millisecondsLeft / 1_000)),
        };
    }
}

export const UserController = bindController(UserControllerDefinition);
