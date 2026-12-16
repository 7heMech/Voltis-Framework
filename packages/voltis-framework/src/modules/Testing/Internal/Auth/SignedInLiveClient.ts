import type { Application } from "#voltis/modules/System/Application";
import { CsrfTokenCarrier } from "#voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import type { SignedInClientRequest } from "#voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import type { SessionLiveAnswer } from "#voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { SessionLiveBrowser } from "#voltis/modules/Testing/Internal/Session/SessionLiveBrowser";
import type { LiveServerAddress } from "#voltis/modules/Testing/Internal/Session/SessionLiveBrowser";

/** A user as the auth live app's routes answer one: their id as text and their address. */
export type LiveAnsweredUser = {
    readonly id: string;
    readonly email: string;
};

/**
 * Who a request acted as, as the auth live app's `/me` answers it, and
 * every other page of the app that says who it ran as: the user the
 * request acts as, the user signed in behind them while their session
 * acts as another user, and what the request's `context.auth` reported.
 */
export type LiveWhoAmI = {
    readonly user: LiveAnsweredUser | null;
    readonly impersonator: LiveAnsweredUser | null;
    readonly isAuthenticated: boolean;
    readonly isImpersonating: boolean;
};

/** A user signed up through the auth live app's `/sign-up` route: the client signed in as them, and their id as text. */
export type SignedUpLiveUser = {
    readonly client: SignedInLiveClient;
    readonly userId: string;
};

/** What a sign-up through `SignedInLiveClient.signedUp()` sends beyond the address and the password. */
export type LiveSignUpForm = {
    /** The first name the form sends; {@link SignedInLiveClient.DEFAULT_FIRST_NAME} when left out. */
    readonly firstName?: string;
};

/**
 * The client the Auth module's live suites sign users in and send
 * requests with: the live tier's counterpart of `SignedInClient`. It
 * sends plain HTTP requests over a real socket, and runs no browser. It
 * keeps the session cookie each answer sets, through `SessionLiveBrowser`,
 * and carries the CSRF token through a `CsrfTokenCarrier`, as
 * `SignedInClient` does.
 *
 * It talks to an app booted in this process, or to a server at an
 * address, such as a minified build a case runs as a process of its own.
 * Its statics sign a user up or in on a new client through the auth live
 * app's `/sign-up` and `/sign-in` routes, the routes of the shipped
 * kit's shape every auth live app has, so the suites do it in one way.
 * `whoAmI()`, `whoAmIOf()` and `whoCarries()` read who a request acted
 * as from the app's `/me`, or from any page of the app that answers as
 * `/me` does, failing loud for any other answer.
 */
export class SignedInLiveClient
{
    public static readonly displayName: string = "SignedInLiveClient";

    /** The auth live app's route that starts the session, makes its token and answers with no content. */
    public static readonly CSRF_TOKEN_PATH: string = CsrfTokenCarrier.CSRF_TOKEN_PATH;

    /**
     * The auth live app's route that makes a user from an address, a
     * password and a first name, signs them in and answers `201` with
     * their id.
     */
    public static readonly SIGN_UP_PATH: string = "/sign-up";

    /** The auth live app's route that signs a user in with an address and a password, answering `200` with their id. */
    public static readonly SIGN_IN_PATH: string = "/sign-in";

    /** The auth live app's route that answers who the request acts as, open to a guest too. */
    public static readonly WHO_AM_I_PATH: string = "/me";

    /** What `/me` answers for a request no user is signed in on. */
    public static readonly GUEST: LiveWhoAmI = { user: null, impersonator: null, isAuthenticated: false, isImpersonating: false };

    /** The first name a sign-up sends when a case names none. */
    public static readonly DEFAULT_FIRST_NAME: string = "Ada";

    private readonly server: Application | LiveServerAddress;

    private readonly cookieKeeper: SessionLiveBrowser;

    private readonly tokenCarrier: CsrfTokenCarrier<SessionLiveAnswer>;

    public constructor(server: Application | LiveServerAddress)
    {
        const cookieKeeper = new SessionLiveBrowser(server);

        this.server = server;
        this.cookieKeeper = cookieKeeper;
        this.tokenCarrier = new CsrfTokenCarrier<SessionLiveAnswer>({
            send: async (path, request) => await cookieKeeper.send(request.method, path, {
                headers: request.headers,
                ...(request.body === undefined ? {} : { body: request.body }),
            }),
            headersOf: (answer) => answer.headers,
        });
    }

    /**
     * Signs a new user up from a new client of `server`, through the
     * `/sign-up` route, which signs them in, and answers that client with
     * the new user's id as text. Fails loud, naming the address and the
     * answer, unless the sign-up answers `201`.
     */
    public static async signedUp(
        server: Application | LiveServerAddress,
        emailAddress: string,
        password: string,
        form: LiveSignUpForm = {}
    ): Promise<SignedUpLiveUser>
    {
        const client = new SignedInLiveClient(server);
        const answer = await client.send("POST", SignedInLiveClient.SIGN_UP_PATH, {
            json: { email: emailAddress, password: password, firstName: form.firstName ?? SignedInLiveClient.DEFAULT_FIRST_NAME },
        });

        if (answer.status !== 201)
        {
            throw new Error(`SignedInLiveClient: signing ${emailAddress} up answered ${answer.status}: ${answer.body}`);
        }

        return { client: client, userId: SignedInLiveClient.idAnsweredBy(answer) };
    }

    /**
     * A new client of `server` signed in as `emailAddress` through the
     * `/sign-in` route, as another browser or device of the user's would
     * be. Fails loud, naming the address and the answer, unless the
     * sign-in answers `200`.
     */
    public static async signedIn(server: Application | LiveServerAddress, emailAddress: string, password: string): Promise<SignedInLiveClient>
    {
        const client = new SignedInLiveClient(server);
        const answer = await client.send("POST", SignedInLiveClient.SIGN_IN_PATH, { json: { email: emailAddress, password: password } });

        if (answer.status !== 200)
        {
            throw new Error(`SignedInLiveClient: signing ${emailAddress} in answered ${answer.status}: ${answer.body}`);
        }

        return client;
    }

    /** Whether `emailAddress` and `password` sign in, tried from a new client of `server`, whose session is then left unused. */
    public static async signsIn(server: Application | LiveServerAddress, emailAddress: string, password: string): Promise<boolean>
    {
        return (await SignedInLiveClient.attemptSignIn(server, { email: emailAddress, password: password })).status === 200;
    }

    /**
     * How the `/sign-in` route answered `credentials`, sent from a new
     * client of `server`: for a case that reads how a sign-in was
     * refused, or sends credentials no form would, a field left out
     * among them.
     */
    public static async attemptSignIn(server: Application | LiveServerAddress, credentials: Readonly<Record<string, unknown>>): Promise<SessionLiveAnswer>
    {
        return await new SignedInLiveClient(server).send("POST", SignedInLiveClient.SIGN_IN_PATH, { json: credentials });
    }

    /**
     * Who `answer`, an answer of `/me` or of a page that answers as it
     * does, says the request acted as. Fails loud, naming the status and
     * the body, for any other answer, so a request that never reached
     * such a page is never read as a guest.
     */
    public static whoAmIOf(answer: SessionLiveAnswer): LiveWhoAmI
    {
        const body: unknown = answer.status === 200 ? JSON.parse(answer.body) : null;

        if (typeof body !== "object" || body === null || "isAuthenticated" in body === false || "user" in body === false)
        {
            throw new Error(`SignedInLiveClient: an answer saying who the request acted as was expected, and this one is ${answer.status}: ${answer.body}`);
        }

        return body as LiveWhoAmI;
    }

    /**
     * Who the app at `server` takes a request carrying `cookie` to be, as
     * when someone replays a cookie they copied, read from `/me`.
     */
    public static async whoCarries(server: Application | LiveServerAddress, cookie: string | null): Promise<LiveWhoAmI>
    {
        const browser = new SessionLiveBrowser(server);

        browser.cookie = cookie;

        return SignedInLiveClient.whoAmIOf(await browser.send("GET", SignedInLiveClient.WHO_AM_I_PATH));
    }

    /** The id a sign-up answered with, as text. Fails loud for an answer that names none. */
    private static idAnsweredBy(answer: SessionLiveAnswer): string
    {
        const body: unknown = JSON.parse(answer.body);
        const answeredId: unknown = typeof body === "object" && body !== null ? Reflect.get(body, "id") : undefined;

        if (typeof answeredId !== "string" && typeof answeredId !== "number")
        {
            throw new Error(`SignedInLiveClient: a sign-up answered with no id: ${answer.body}`);
        }

        return String(answeredId);
    }

    /** The CSRF token the last answer that carried one gave, or `null` before any has. */
    public get csrfToken(): string | null
    {
        return this.tokenCarrier.csrfToken;
    }

    /** The session cookie held, as a `Cookie` header's pair, or `null` for none. */
    public get cookie(): string | null
    {
        return this.cookieKeeper.cookie;
    }

    /** Forgets the token held, as `voltis/client`'s `forgetCsrfToken()` does once the app has ended its session. */
    public forgetCsrfToken(): void
    {
        this.tokenCarrier.forgetCsrfToken();
    }

    /**
     * A second client of the same server holding the cookie and the CSRF
     * token this one holds now, as a second tab of the same browser
     * opened now would. From here on each keeps what its own answers
     * set, so a case can send a request with the session as it stands
     * now while the first client's request changes it, as a request
     * already on its way when another tab's answer arrives would be.
     */
    public copyWithSameCookieAndToken(): SignedInLiveClient
    {
        const copy = new SignedInLiveClient(this.server);
        const heldCsrfToken = this.tokenCarrier.csrfToken;

        copy.cookieKeeper.cookie = this.cookieKeeper.cookie;

        if (heldCsrfToken !== null)
        {
            copy.tokenCarrier.holdCsrfToken(heldCsrfToken);
        }

        return copy;
    }

    /** Asks the token route for a token and keeps it. */
    public async fetchCsrfToken(): Promise<SessionLiveAnswer>
    {
        return await this.tokenCarrier.fetchCsrfToken();
    }

    /** Who the app takes this client's session to be, read from `/me`. */
    public async whoAmI(): Promise<LiveWhoAmI>
    {
        return SignedInLiveClient.whoAmIOf(await this.send("GET", SignedInLiveClient.WHO_AM_I_PATH));
    }

    /** Sends one request, asking the token route first when it sends the token and the client holds none. */
    public async send(method: string, path: string, request: SignedInClientRequest = {}): Promise<SessionLiveAnswer>
    {
        return await this.tokenCarrier.send(method, path, request);
    }
}
