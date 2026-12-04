import { AllowWritesWhileImpersonatingMiddleware, RequireGuestMiddleware, RequireVerifiedEmailMiddleware } from 'voltis/auth';
import { ApplicationEnvironment, config } from 'voltis/config';
import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { AdminUsersController } from '@modules/Users/Interface/Controllers/AdminUsersController';
import { EmailChangeController } from '@modules/Users/Interface/Controllers/EmailChangeController';
import { EmailVerificationController } from '@modules/Users/Interface/Controllers/EmailVerificationController';
import { ImpersonationController } from '@modules/Users/Interface/Controllers/ImpersonationController';
import { MagicLinkController } from '@modules/Users/Interface/Controllers/MagicLinkController';
import { PasswordResetController } from '@modules/Users/Interface/Controllers/PasswordResetController';
import { SignInController } from '@modules/Users/Interface/Controllers/SignInController';
import { UserController } from '@modules/Users/Interface/Controllers/UserController';
import { RequireAdminMiddleware } from '@modules/Users/Interface/Middleware/RequireAdminMiddleware';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { AppShellController } from '@shared/Interface/Controllers/AppShellController';

/**
 * The routes of the app's users and its admins, in three parts: the
 * pages, what a page reads, under /data, and what a page changes, under
 * /action. Each group names its middleware, so a route's protection is
 * read where the route is written.
 */
export function registerUsersRoutes(router: Router): void
{
    registerPageRoutes(router);
    registerDataRoutes(router);
    registerActionRoutes(router);
}

/**
 * The pages. Each address answers with the shell the Vue application
 * starts in, and the Vue router then shows the page.
 *
 * They are outside every group, so a page opens while the app has no
 * database: the sign-in page can then show what is left to set up. A
 * page's protection is on the routes it reads and changes, below. The
 * Vue router's own checks only save a visitor from opening a page that
 * would be refused.
 */
function registerPageRoutes(router: Router): void
{
    router.get(usersPages.signIn, AppShellController.show).name('users.pages.sign-in');
    router.get(usersPages.signUp, AppShellController.show).name('users.pages.sign-up');
    router.get(usersPages.forgotPassword, AppShellController.show).name('users.pages.forgot-password');
    router.get(usersPages.resetPassword, AppShellController.show).name('users.pages.reset-password');
    router.get(usersPages.setPassword, AppShellController.show).name('users.pages.set-password');
    router.get(usersPages.verifyEmail, AppShellController.show).name('users.pages.verify-email');
    router.get(usersPages.profile, AppShellController.show).name('users.pages.profile');
    router.get(usersPages.magicLink, AppShellController.show).name('users.pages.magic-link');
    router.get(usersPages.verifiedOnly, AppShellController.show).name('users.pages.verified-only');
    router.get(usersPages.activity, AppShellController.show).name('users.pages.activity');
    router.get(usersPages.adminUsers, AppShellController.show).name('users.pages.admin-users');
}

/** What a page reads. Each answers JSON. */
function registerDataRoutes(router: Router): void
{
    // Whether sign-in is set up, and what is left to do, for the set-up
    // guide a development build shows. It is outside every group, so it
    // answers before the app has a database or a session table. It names
    // tables, columns and commands, which are the developer's business,
    // so it is not registered in production.
    if (config.getOrFail<string>('app.environment') !== ApplicationEnvironment.PRODUCTION)
    {
        router.get('/data/users/setup', UserController.setup).name('users.setup');
    }

    // The web group: a session, the CSRF check, and the signed-in user
    // loaded. A visitor who is not signed in reaches this, and is
    // answered with no user.
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get('/data/users/me', UserController.current).name('users.current');
    });

    // The auth group beside the web group: a signed-in user is needed.
    // A script that is not signed in gets a 401.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        // How the signed-in user's verification code stands, and the
        // change of address they have waiting.
        group.get('/data/users/me/verification-code', EmailVerificationController.codeStatus).name('users.email.code-status');
        group.get('/data/users/me/email-change', EmailChangeController.pending).name('users.email.change.pending');

        // A stream the signed-in user's page keeps open. The framework
        // ends it when their session ends.
        group.get('/data/users/me/activity', UserController.activity).name('users.activity');

        // A route that needs a verified email address. A signed-in user
        // whose address is not verified is answered with a 403 whose
        // code is `email_unverified`, which the browser's client turns
        // into a move to the verify page.
        group.get('/data/users/verified-only', UserController.verifiedOnly)
            .middleware(RequireVerifiedEmailMiddleware)
            .name('users.verified-only');
    });

    // The admin's routes: a signed-in user who is an admin. The
    // framework has no roles yet, so the app's own middleware reads the
    // users table's isAdmin column.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware] }, (group) =>
    {
        group.get('/data/admin/users', AdminUsersController.index).name('admin.users.index');
    });
}

/** What a page changes. Each is a POST, so the web group's CSRF check covers it. */
function registerActionRoutes(router: Router): void
{
    // A visitor who is not signed in reaches these.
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

        // The mark lets signing out through while an admin is signed in
        // as another user in read-only mode, where signing out and
        // stopping are the two changes that are still allowed.
        group.post('/action/users/sign-out', SignInController.signOut)
            .middleware(AllowWritesWhileImpersonatingMiddleware)
            .name('users.sign-out');

        // A forgotten password: asking for the link, and using it. Each
        // answers the same whether or not the address has an account.
        // The page a first-password link opens posts to the second too.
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

    // A signed-in user is needed.
    //
    // An app that wants every signed-in page to need a verified email
    // address adds RequireVerifiedEmailMiddleware to this group and to
    // the auth group under /data, and keeps the routes the verify page
    // itself uses outside it: the two that send and check the code, the
    // code's state, the current user, and signing out. With one of
    // those inside, the verify page would send itself round in a loop.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        // Verifying the signed-in user's own address: sending them a
        // code, and the code they type in.
        group.post('/action/users/email/verification-code', EmailVerificationController.send).name('users.email.send-code');
        group.post('/action/users/email/verify', EmailVerificationController.verify).name('users.email.verify');

        // Changing the signed-in user's own address: asking for the
        // change, typing in the code sent to the new address, having a
        // new code sent, and cancelling. None carries the mark for
        // signing in as another user: the framework refuses each of
        // them there.
        group.post('/action/users/email/change', EmailChangeController.request).name('users.email.change.request');
        group.post('/action/users/email/change/confirm', EmailChangeController.confirm).name('users.email.change.confirm');
        group.post('/action/users/email/change/resend', EmailChangeController.resend).name('users.email.change.resend');
        group.post('/action/users/email/change/cancel', EmailChangeController.cancel).name('users.email.change.cancel');

        group.post('/action/users/password/change', UserController.changePassword).name('users.password.change');

        // Stopping being signed in as another user. It is not an admin
        // route: while it lasts the request acts as the other user, who
        // is no admin. The mark lets this POST through read-only mode.
        group.post('/action/admin/impersonation/stop', ImpersonationController.stop)
            .middleware(AllowWritesWhileImpersonatingMiddleware)
            .name('admin.impersonation.stop');
    });

    // The admin's routes.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth, RequireAdminMiddleware] }, (group) =>
    {
        group.post('/action/admin/users', AdminUsersController.create).name('admin.users.create');
        group.post('/action/admin/users/email', AdminUsersController.replaceEmail).name('admin.users.replace-email');

        // Signing the admin in as another user. The rule given to
        // Auth.configure() decides whether this admin may, for this user.
        group.post('/action/admin/impersonation', ImpersonationController.start).name('admin.impersonation.start');
    });
}
