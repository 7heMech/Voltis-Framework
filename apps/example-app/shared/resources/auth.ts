import { reactive } from 'vue';
import type { RouteLocationNormalized, RouteLocationRaw, Router } from 'vue-router';
import { RequestFailedError } from 'voltis/client';
import type { VoltisClient } from 'voltis/client';
import type { AuthSetupJson } from '@modules/Users/Interface/Resources/AuthSetupJson';
import type { CurrentUserJson } from '@modules/Users/Interface/Resources/CurrentUserJson';
import type { ImpersonationJson } from '@modules/Users/Interface/Resources/ImpersonationJson';
import type { UserJson } from '@modules/Users/Interface/Resources/UserJson';
import { usersPages } from '@modules/Users/Interface/Routes/users.pages';

/**
 * Why the page could not learn who is signed in: the server could not be
 * reached at all, or it answered with an error of its own, as it does
 * while it cannot reach its database.
 */
export type CurrentUserLoadFailure = 'server-unreachable' | 'server-error';

type CurrentUserState = {
    /** Why the last read of the server failed, or null when it answered. */
    loadFailure: CurrentUserLoadFailure | null;

    /** Whether sign-in is set up, or null until the server has said. */
    setup: AuthSetupJson | null;

    /** The user the page's requests act as, or null for a visitor who is not signed in. */
    user: UserJson | null;

    /** Set while an admin is signed in as `user`. */
    impersonation: ImpersonationJson | null;
};

/**
 * Who is signed in, for every page of the Vue application.
 *
 * It asks the server once, before the first page opens: whether sign-in
 * is set up, and, when it is, who is signed in. From then on the pages
 * that sign someone in or out tell it, so every page shows the same user
 * with no second request.
 *
 * What it knows is a copy for the page's convenience. The server decides
 * who is signed in at every request, and refuses one this copy got wrong.
 */
class CurrentUserStore
{
    private readonly state: CurrentUserState = reactive<CurrentUserState>({
        loadFailure: null,
        setup: null,
        user: null,
        impersonation: null,
    });

    /** The first read of the server, which every page's opening waits for, or null before any page has opened. */
    private firstLoad: Promise<void> | null = null;

    /** The user the page's requests act as, or null for a visitor who is not signed in. */
    public get user(): UserJson | null
    {
        return this.state.user;
    }

    /** Who the admin is and how long is left, while an admin is signed in as `user`. */
    public get impersonation(): ImpersonationJson | null
    {
        return this.state.impersonation;
    }

    /** What is left to set up before anyone can sign in. Empty once sign-in is set up, and until the server has said. */
    public get setupSteps(): AuthSetupJson['steps']
    {
        return this.state.setup === null ? [] : this.state.setup.steps;
    }

    /**
     * Why the page could not learn who is signed in, or null when the
     * server answered. While it is set, App.vue shows PageUnavailable in
     * place of any page whose route needs to know who is signed in (its
     * meta has `usesAuth`, `requiresAuth` or `requiresVerifiedEmail`),
     * which would otherwise take the person for signed out.
     */
    public get loadFailure(): CurrentUserLoadFailure | null
    {
        return this.state.loadFailure;
    }

    /** Whether the server has said that sign-in is not set up yet. */
    public get needsSetup(): boolean
    {
        return this.state.setup !== null && this.state.setup.installed === false;
    }

    /**
     * Asks the server whether sign-in is set up and who is signed in.
     * The first call asks, and every call waits for that one answer.
     */
    public load(client: VoltisClient): Promise<void>
    {
        this.firstLoad ??= this.reload(client);

        return this.firstLoad;
    }

    /**
     * Asks the server again. The set-up route is asked first, since it
     * answers with no database. The current user's route needs one, so
     * it is asked only once sign-in is set up.
     */
    public async reload(client: VoltisClient): Promise<void>
    {
        try
        {
            const { data: setup } = await client.get<AuthSetupJson>('/data/users/setup');

            this.state.setup = setup;
            this.state.loadFailure = null;

            if (setup.installed === false)
            {
                this.setCurrentUser({ user: null, impersonation: null });

                return;
            }

            const { data: currentUser } = await client.get<CurrentUserJson>('/data/users/me');

            this.setCurrentUser(currentUser);
        }
        catch (loadError)
        {
            // The server could not say, which is not the same as nobody
            // being signed in: App.vue shows PageUnavailable in place of a
            // page whose route needs to know, and the next page asks again.
            this.firstLoad = null;
            this.state.loadFailure = loadError instanceof RequestFailedError ? 'server-error' : 'server-unreachable';
            console.error('The page could not ask the server who is signed in.', loadError);
        }
    }

    /** Takes the server's answer to "who is signed in?". */
    public setCurrentUser(currentUser: CurrentUserJson): void
    {
        this.state.user = currentUser.user;
        this.state.impersonation = currentUser.impersonation;
    }

    /** Told by the page that signed a user in, or changed something about them, with the user the server answered. */
    public setUser(user: UserJson): void
    {
        this.state.user = user;
    }

    /** Told once nobody is signed in: the user signed out, or the server said their session has ended. */
    public forgetUser(): void
    {
        this.state.user = null;
        this.state.impersonation = null;
    }

    /**
     * Has the router check each page before it opens:
     *
     * - a page whose route has `requiresAuth` sends a visitor who is not
     *   signed in to the sign-in page;
     * - a page whose route has `requiresVerifiedEmail` also sends a
     *   signed-in user whose address is not verified to the verify page.
     *
     * Either way the page asked for travels along as `next`, so the
     * person lands on it afterwards.
     *
     * These checks are for the visitor's convenience: a page they stop
     * would have opened only to be refused. What protects the app is the
     * middleware on the server's routes.
     */
    public protect(router: Router, client: VoltisClient): void
    {
        router.beforeEach(async (to: RouteLocationNormalized): Promise<RouteLocationRaw | true> =>
        {
            await this.load(client);

            // While sign-in is not set up nobody can be signed in, and
            // App.vue shows the set-up steps in the page's place. While the
            // server could not say who is signed in, App.vue says that in
            // the page's place instead of sending the person to sign in.
            if (this.needsSetup || this.loadFailure !== null)
            {
                return true;
            }

            const needsVerifiedEmail = to.meta.requiresVerifiedEmail === true;
            const needsSignedInUser = to.meta.requiresAuth === true || needsVerifiedEmail;

            if (needsSignedInUser && this.user === null)
            {
                return { path: usersPages.signIn, query: { next: to.fullPath } };
            }

            if (needsVerifiedEmail && this.user !== null && this.user.isEmailVerified === false)
            {
                return { path: usersPages.verifyEmail, query: { next: to.fullPath } };
            }

            return true;
        });
    }
}

export const auth = new CurrentUserStore();

/** The longest `next` path taken, in UTF-8 bytes, which is the longest the server writes into an address. */
const LONGEST_NEXT_PATH_IN_BYTES = 2048;

/**
 * Whether `candidate` is a path inside the app, by the rule the server
 * holds a `next` path to:
 *
 * - it starts with exactly one slash, since a browser reads `//host` as
 *   another site's address;
 * - it holds no backslash, which a browser reads as a slash;
 * - it holds no control character, since a browser removes a tab or a
 *   line break from an address before reading it;
 * - it is at most 2,048 bytes long.
 */
function isPathInsideTheApp(candidate: unknown): candidate is string
{
    if (typeof candidate !== 'string' || candidate.startsWith('/') === false || candidate.startsWith('//'))
    {
        return false;
    }

    for (let index = 0; index < candidate.length; index++)
    {
        const codeUnit = candidate.charCodeAt(index);
        const isBackslash = codeUnit === 0x5c;
        const isControlCharacter = codeUnit <= 0x1f || (codeUnit >= 0x7f && codeUnit <= 0x9f);

        if (isBackslash || isControlCharacter)
        {
            return false;
        }
    }

    return new TextEncoder().encode(candidate).byteLength <= LONGEST_NEXT_PATH_IN_BYTES;
}

/**
 * The page a `next` value names, or `fallback` when it names none. Only a
 * path inside the app is taken: the value comes from the page's address,
 * which anyone can write.
 */
export function pathFromNext(next: unknown, fallback: string): string
{
    return isPathInsideTheApp(next) ? next : fallback;
}
