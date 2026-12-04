import { RequireGuestMiddleware } from 'voltis/auth';
import { ApplicationEnvironment, config } from 'voltis/config';
import type { Router } from 'voltis/http';
import { HttpGroup } from 'voltis/http';
import { EmailChangeController } from '@modules/Users/Interface/Controllers/EmailChangeController';
import { EmailVerificationController } from '@modules/Users/Interface/Controllers/EmailVerificationController';
import { PasswordResetController } from '@modules/Users/Interface/Controllers/PasswordResetController';
import { SignInController } from '@modules/Users/Interface/Controllers/SignInController';
import { UserController } from '@modules/Users/Interface/Controllers/UserController';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';
import { AppShellController } from '@shared/Interface/Controllers/AppShellController';

/**
 * The routes of the app's users, in three parts: the pages, what a page
 * reads, under /data, and what a page changes, under /action. Each group
 * names its middleware, so a route's protection is read where the route
 * is written.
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
}

/** What a page reads. Each answers JSON. */
function registerDataRoutes(router: Router): void
{
    // Whether sign-in is set up, and what is left to do, for the set-up
    // guide a development build shows. It is outside every group, so it
    // answers before the app has a database or a session table. It names
    // tables, columns and commands, which are the developer's business,
    // so it is not registered in production.
    //
    // TODO (before launch): once sign-in is set up, delete the set-up
    // guide, this route with it. AuthSetupGuide.vue, in
    // modules/Users/resources/pages/, lists every piece.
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

        // A POST, so the CSRF check covers it: no other site's page can
        // sign a visitor out.
        group.post('/action/users/sign-out', SignInController.signOut).name('users.sign-out');

        // A forgotten password: asking for the link, and using it. Each
        // answers the same whether or not the address has an account.
        // The page a first-password link opens posts to the second too.
        group.post('/action/users/password/reset-link', PasswordResetController.sendLink).name('users.password.send-reset-link');
        group.post('/action/users/password/reset', PasswordResetController.reset).name('users.password.reset');
    });

    // A signed-in user is needed.
    //
    // An app that wants every signed-in page to need a verified email
    // address adds RequireVerifiedEmailMiddleware, from voltis/auth, to
    // this group and to the auth group under /data, and keeps the
    // routes the verify page itself uses outside it: the two that send
    // and check the code, the code's state, the current user, and
    // signing out. With one of those inside, the verify page would send
    // itself round in a loop. A page that needs a verified address
    // marks its route `requiresVerifiedEmail` in resources/routes.ts.
    router.group({ middleware: [HttpGroup.Web, HttpGroup.Auth] }, (group) =>
    {
        // Verifying the signed-in user's own address: sending them a
        // code, and the code they type in.
        group.post('/action/users/email/verification-code', EmailVerificationController.send).name('users.email.send-code');
        group.post('/action/users/email/verify', EmailVerificationController.verify).name('users.email.verify');

        // Changing the signed-in user's own address: asking for the
        // change, typing in the code sent to the new address, having a
        // new code sent, and cancelling.
        group.post('/action/users/email/change', EmailChangeController.request).name('users.email.change.request');
        group.post('/action/users/email/change/confirm', EmailChangeController.confirm).name('users.email.change.confirm');
        group.post('/action/users/email/change/resend', EmailChangeController.resend).name('users.email.change.resend');
        group.post('/action/users/email/change/cancel', EmailChangeController.cancel).name('users.email.change.cancel');

        group.post('/action/users/password/change', UserController.changePassword).name('users.password.change');
    });
}
