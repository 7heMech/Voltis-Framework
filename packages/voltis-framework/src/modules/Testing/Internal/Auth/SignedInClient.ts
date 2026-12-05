import { CsrfTokenCarrier } from "@voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import type { SignedInClientRequest } from "@voltis/modules/Testing/Internal/Auth/CsrfTokenCarrier";
import type { SessionBrowser } from "@voltis/modules/Testing/Internal/Session/SessionBrowser";
import type { SentRequest, SessionKernelHarness } from "@voltis/modules/Testing/Internal/Session/SessionKernelHarness";

/**
 * The client the Auth module's integration suites sign users in and send
 * requests with. It sends plain HTTP requests into the kernel through a
 * `SessionKernelHarness`, in this process with no socket, and runs no
 * browser. It keeps the session cookie each answer sets, through the
 * harness's `SessionBrowser`, and carries the CSRF token through a
 * `CsrfTokenCarrier`, as its live counterpart, `SignedInLiveClient`, does.
 *
 * `signIn()` posts a user's address and password to the route a case
 * named for it, and keeps what its answer gave.
 */
export class SignedInClient
{
    public static readonly displayName: string = "SignedInClient";

    /** The route `AuthTestWiring` registers, which starts the session, makes its token and answers with no content. */
    public static readonly CSRF_TOKEN_PATH: string = CsrfTokenCarrier.CSRF_TOKEN_PATH;

    private readonly tokenCarrier: CsrfTokenCarrier<SentRequest>;

    private constructor(private readonly cookieKeeper: SessionBrowser)
    {
        this.tokenCarrier = new CsrfTokenCarrier<SentRequest>({
            send: async (path, request) => await cookieKeeper.send(path, request),
            headersOf: (sent) => sent.response.headers,
        });
    }

    /** A client with no cookie and no token yet, over `harness`. */
    public static over(harness: SessionKernelHarness): SignedInClient
    {
        return new SignedInClient(harness.browser());
    }

    /** The CSRF token the last answer that carried one gave, or `null` before any has. */
    public get csrfToken(): string | null
    {
        return this.tokenCarrier.csrfToken;
    }

    /** The session cookie held, as a `Cookie` header's pair, or `null` for none. */
    public get cookie(): string | null
    {
        return this.cookieKeeper.cookieHeader;
    }

    /** Forgets the token held, as `voltis/client`'s `forgetCsrfToken()` does once the app has ended its session. */
    public forgetCsrfToken(): void
    {
        this.tokenCarrier.forgetCsrfToken();
    }

    /** Asks the token route for a token and keeps it. */
    public async fetchCsrfToken(): Promise<SentRequest>
    {
        return await this.tokenCarrier.fetchCsrfToken();
    }

    /** Posts `emailAddress` and `password` as JSON to `signInPath`, the route a case registered that calls `context.auth.authenticate()`. */
    public async signIn(signInPath: string, emailAddress: string, password: string): Promise<SentRequest>
    {
        return await this.send("POST", signInPath, { json: { email: emailAddress, password: password } });
    }

    /** Sends one request, asking the token route first when it sends the token and the client holds none. */
    public async send(method: string, path: string, request: SignedInClientRequest = {}): Promise<SentRequest>
    {
        return await this.tokenCarrier.send(method, path, request);
    }
}
