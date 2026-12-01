import { RequireGuestMiddleware } from 'voltis/auth';
import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { EmailVerificationController } from '@modules/Users/Interface/Controllers/EmailVerificationController';
import { MagicLinkController } from '@modules/Users/Interface/Controllers/MagicLinkController';
import { PasswordResetController } from '@modules/Users/Interface/Controllers/PasswordResetController';
import { SignInController } from '@modules/Users/Interface/Controllers/SignInController';
import { UserController } from '@modules/Users/Interface/Controllers/UserController';

/**
 * The routes of the app's users. What a page changes is under /action
 * and what it reads is under /data, each answering JSON.
 */
export function registerUsersRoutes(router: Router): void
{
    // The web group: a session, the CSRF check, and the signed-in user
    // loaded. A visitor who is not signed in reaches these.
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        // Signing up and signing in are for a visitor who is not signed
        // in yet: a signed-in user is refused.
        group.post('/action/users/sign-up', SignInController.signUp)
            .middleware(RequireGuestMiddleware)
            .name('users.sign-up');
        group.post('/action/users/sign-in', SignInController.signIn)
            .middleware(RequireGuestMiddleware)
            .name('users.sign-in');

        // A POST, so the CSRF check covers it: no other site's page can
        // sign a visitor out.
        group.post('/action/users/sign-out', SignInController.signOut).name('users.sign-out');

        // A forgotten password: asking for the link, and using it. Each
        // answers the same whether or not the address has an account.
        group.post('/action/users/password/reset-link', PasswordResetController.sendLink).name('users.password.send-reset-link');
        group.post('/action/users/password/reset', PasswordResetController.reset).name('users.password.reset');

        // Signing in with a mailed link: asking for one, and the button
        // on the link's page, which posts the link's token.
        group.post('/action/users/sign-in/link', MagicLinkController.sendLink)
            .middleware(RequireGuestMiddleware)
            .name('users.sign-in.send-link');
        group.post('/action/users/sign-in/link/use', MagicLinkController.signIn)
            .middleware(RequireGuestMiddleware)
            .name('users.sign-in.use-link');
    });

    // The auth group beside the web group: a signed-in user is needed.
    // A script that is not signed in gets a 401.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        group.get('/data/users/me', UserController.current).name('users.current');

        // Verifying the signed-in user's own address: sending them a
        // code, and the code they type in.
        group.post('/action/users/email/verification-code', EmailVerificationController.send).name('users.email.send-code');
        group.post('/action/users/email/verify', EmailVerificationController.verify).name('users.email.verify');
    });
}
