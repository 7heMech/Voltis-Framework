import type { PageRoute } from '@shared/resources/PageRoute';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';

/**
 * The users module's pages, for the Vue router. Each address comes from the
 * page-path file the server's routes read too. A page's component is loaded
 * when the page is first opened, so each page is its own file in the build.
 *
 * What a page needs of sign-in is said in its `meta`, which the router's
 * guard in shared/resources/auth.ts and App.vue read before the page
 * opens:
 *
 * - `usesAuth`: the page is part of signing in and works for a visitor.
 *   Until sign-in is set up, and while the server cannot say who is
 *   signed in, App.vue shows the set-up steps, or that the page cannot
 *   load, in its place, as it does for the two fields below.
 * - `requiresAuth`: a visitor who is not signed in is sent to the sign-in
 *   page.
 * - `requiresVerifiedEmail`: a signed-in user whose email address is not
 *   verified is sent to the verify page.
 *
 * These save a visitor from opening a page that would be refused. The
 * protection itself is the middleware on the server's routes, in
 * Interface/Routes/users.routes.ts.
 */
export const usersRoutes: PageRoute[] = [
    {
        path: usersPages.signIn,
        name: 'users.sign-in',
        component: () => import('@modules/Users/resources/pages/SignIn.vue'),
        meta: { title: 'Sign in', usesAuth: true },
    },
    {
        path: usersPages.signUp,
        name: 'users.sign-up',
        component: () => import('@modules/Users/resources/pages/SignUp.vue'),
        meta: { title: 'Sign up', usesAuth: true },
    },
    {
        path: usersPages.forgotPassword,
        name: 'users.forgot-password',
        component: () => import('@modules/Users/resources/pages/ForgotPassword.vue'),
        meta: { title: 'Forgotten password', usesAuth: true },
    },
    {
        path: usersPages.resetPassword,
        name: 'users.reset-password',
        component: () => import('@modules/Users/resources/pages/ResetPassword.vue'),
        meta: { title: 'Choose a new password', usesAuth: true },
    },
    {
        path: usersPages.setPassword,
        name: 'users.set-password',
        component: () => import('@modules/Users/resources/pages/SetPassword.vue'),
        meta: { title: 'Choose your password', usesAuth: true },
    },
    {
        path: usersPages.verifyEmail,
        name: 'users.verify-email',
        component: () => import('@modules/Users/resources/pages/VerifyEmail.vue'),
        meta: { title: 'Verify your email address', requiresAuth: true },
    },
    {
        path: usersPages.profile,
        name: 'users.profile',
        component: () => import('@modules/Users/resources/pages/Profile.vue'),
        meta: { title: 'Your profile', requiresAuth: true },
    },
    {
        path: usersPages.magicLink,
        name: 'users.magic-link',
        component: () => import('@modules/Users/resources/pages/MagicLink.vue'),
        meta: { title: 'Sign in with a link', usesAuth: true },
    },
    {
        path: usersPages.verifiedOnly,
        name: 'users.verified-only',
        component: () => import('@modules/Users/resources/pages/VerifiedOnly.vue'),
        meta: { title: 'Verified addresses only', requiresVerifiedEmail: true },
    },
    {
        path: usersPages.activity,
        name: 'users.activity',
        component: () => import('@modules/Users/resources/pages/Activity.vue'),
        meta: { title: 'Your activity', requiresAuth: true },
    },
    {
        path: usersPages.adminUsers,
        name: 'users.admin',
        component: () => import('@modules/Users/resources/pages/AdminUsers.vue'),
        meta: { title: 'Users', requiresAuth: true },
    },
];
