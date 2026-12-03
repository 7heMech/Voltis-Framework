import { AllowWritesWhileImpersonatingMiddleware, RequireGuestMiddleware } from 'voltis/auth';
import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { EmailChangeController } from '@modules/Users/Interface/Controllers/EmailChangeController';
import { EmailVerificationController } from '@modules/Users/Interface/Controllers/EmailVerificationController';
import { ImpersonationController } from '@modules/Users/Interface/Controllers/ImpersonationController';
import { MagicLinkController } from '@modules/Users/Interface/Controllers/MagicLinkController';
import { PasswordResetController } from '@modules/Users/Interface/Controllers/PasswordResetController';
import { SignInController } from '@modules/Users/Interface/Controllers/SignInController';
import { UserController } from '@modules/Users/Interface/Controllers/UserController';
import { RequireAdminMiddleware } from '@modules/Users/Interface/Middleware/RequireAdminMiddleware';

/**
 * The routes of the app's users and its admins. What a page changes is
 * under /action and what it reads is under /data, each answering JSON.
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
        // sign a visitor out. The mark lets it through while an admin is
        // signed in as another user in read-only mode, where signing
        // out and stopping are the two changes that are still allowed.
        group.post('/action/users/sign-out', SignInController.signOut)
            .middleware(AllowWritesWhileImpersonatingMiddleware)
            .name('users.sign-out');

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

        // Changing the signed-in user's own address: asking for the
        // change, typing in the code sent to the new address, and what
        // the account page does with a change that waits. None carries
        // the mark for signing in as another user: the framework
        // refuses each of them there, apart from the read.
        group.post('/action/users/email/change', EmailChangeController.request).name('users.email.change.request');
        group.post('/action/users/email/change/confirm', EmailChangeController.confirm).name('users.email.change.confirm');
        group.get('/data/users/me/email-change', EmailChangeController.pending).name('users.email.change.pending');
        group.post('/action/users/email/change/resend', EmailChangeController.resend).name('users.email.change.resend');
        group.post('/action/users/email/change/cancel', EmailChangeController.cancel).name('users.email.change.cancel');

        // A stream the signed-in user's page keeps open. The framework
        // ends it when their session ends.
        group.get('/data/users/me/activity', UserController.activity).name('users.activity');

        // Stopping being signed in as another user. It is not an admin
        // route: while it lasts the request acts as the other user, who
        // is no admin. The mark lets this POST through read-only mode.
        group.post('/action/admin/impersonation/stop', ImpersonationController.stop)
            .middleware(AllowWritesWhileImpersonatingMiddleware)
            .name('admin.impersonation.stop');
    });

    // The app's admin routes: a signed-in user who is an admin. The
    // framework has no roles yet, so the app's own middleware reads the
    // users table's isAdmin column.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware] }, (group) =>
    {
        // Signing the admin in as another user. The rule given to
        // Auth.configure() decides whether this admin may, for this user.
        group.post('/action/admin/impersonation', ImpersonationController.start).name('admin.impersonation.start');
    });
}
