import type { Application } from "@voltis/modules/System/Application";
import { CsrfTokenCarrier } from "@voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import type { SignedInClientRequest } from "@voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import type { SessionLiveAnswer } from "@voltis/modules/Testing/Internal/Session/SessionLiveApp";
import { SessionLiveBrowser } from "@voltis/modules/Testing/Internal/Session/SessionLiveBrowser";
import type { LiveServerAddress } from "@voltis/modules/Testing/Internal/Session/SessionLiveBrowser";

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
 */
export class SignedInLiveClient
{
    public static readonly displayName: string = "SignedInLiveClient";

    /** The auth live app's route that starts the session, makes its token and answers with no content. */
    public static readonly CSRF_TOKEN_PATH: string = CsrfTokenCarrier.CSRF_TOKEN_PATH;

    private readonly cookieKeeper: SessionLiveBrowser;

    private readonly tokenCarrier: CsrfTokenCarrier<SessionLiveAnswer>;

    public constructor(server: Application | LiveServerAddress)
    {
        const cookieKeeper = new SessionLiveBrowser(server);

        this.cookieKeeper = cookieKeeper;
        this.tokenCarrier = new CsrfTokenCarrier<SessionLiveAnswer>({
            send: async (path, request) => await cookieKeeper.send(request.method, path, {
                headers: request.headers,
                ...(request.body === undefined ? {} : { body: request.body }),
            }),
            headersOf: (answer) => answer.headers,
        });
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

    /** Asks the token route for a token and keeps it. */
    public async fetchCsrfToken(): Promise<SessionLiveAnswer>
    {
        return await this.tokenCarrier.fetchCsrfToken();
    }

    /** Sends one request, asking the token route first when it sends the token and the client holds none. */
    public async send(method: string, path: string, request: SignedInClientRequest = {}): Promise<SessionLiveAnswer>
    {
        return await this.tokenCarrier.send(method, path, request);
    }
}
