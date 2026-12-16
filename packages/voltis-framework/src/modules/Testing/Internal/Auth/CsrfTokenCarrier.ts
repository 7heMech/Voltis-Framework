import { CsrfTokenNames } from "#voltis/modules/Session/Csrf/CsrfTokenNames";

/** What a case may say about one request a signed-in client sends, beyond its method and path. */
export type SignedInClientRequest = {
    /** A body sent as JSON, with `Content-Type: application/json`. None when omitted. */
    readonly json?: unknown;

    /** Headers sent beside the client's own, and over them. */
    readonly headers?: Record<string, string>;

    /** Whether the CSRF token the client holds is sent. It is, on every method but `GET` and `HEAD`, unless a case says otherwise. */
    readonly sendsCsrfToken?: boolean;
};

/** One request as the carrier hands it to the client's transport: its method, its headers, and its body when it has one. */
export type CarriedRequest = {
    readonly method: string;
    readonly headers: Record<string, string>;
    readonly body?: string;
};

/** How one client sends a request and reads the headers of what came back, which is all the carrier needs of it. */
export type CsrfTokenCarrierTransport<AnswerType> = {
    /** Sends one request to `path`, keeping the session cookie as the client keeps it. */
    readonly send: (path: string, request: CarriedRequest) => Promise<AnswerType>;

    /** The headers of an answer `send()` gave. */
    readonly headersOf: (answer: AnswerType) => Headers;
};

/**
 * The CSRF token handling both signed-in clients share, so the in-memory
 * client and the live one send and keep the token in exactly one way.
 * It is needed because the CSRF check refuses a write without the
 * session's token, and every auth case that writes goes through it.
 *
 * It holds the token the last answer carried in its `X-CSRF-Token`
 * header, and sends it on every request but a `GET` or a `HEAD`, as
 * `voltis/client` does. Before a request that sends the token, a carrier
 * that holds none asks the token route for one, as `voltis/client` given
 * a `csrfTokenPath` does. Every request says it came from the app's own
 * page (`Sec-Fetch-Site: same-origin`, which a browser adds by itself)
 * and asks for JSON, unless a case sends other headers. The client it
 * serves decides where a request goes and keeps the session cookie.
 */
export class CsrfTokenCarrier<AnswerType>
{
    public static readonly displayName: string = "CsrfTokenCarrier";

    /** The route the auth fixtures register, which starts the session, makes its token and answers with no content. */
    public static readonly CSRF_TOKEN_PATH: string = "/csrf-token";

    private heldCsrfToken: string | null = null;

    public constructor(private readonly transport: CsrfTokenCarrierTransport<AnswerType>) {}

    /** The CSRF token the last answer that carried one gave, or `null` before any has. */
    public get csrfToken(): string | null
    {
        return this.heldCsrfToken;
    }

    /** Forgets the token held, as `voltis/client`'s `forgetCsrfToken()` does once the app has ended its session. */
    public forgetCsrfToken(): void
    {
        this.heldCsrfToken = null;
    }

    /**
     * Holds `csrfToken` as the token to send from here on, as a page
     * that read it from a response does: for a second client that starts
     * from the token another client holds.
     */
    public holdCsrfToken(csrfToken: string): void
    {
        this.heldCsrfToken = csrfToken;
    }

    /** Asks the token route for a token and keeps it. */
    public async fetchCsrfToken(): Promise<AnswerType>
    {
        return await this.send("GET", CsrfTokenCarrier.CSRF_TOKEN_PATH);
    }

    /** Sends one request, asking the token route first when it sends the token and the carrier holds none, and keeps the token the answer carries. */
    public async send(method: string, path: string, request: SignedInClientRequest = {}): Promise<AnswerType>
    {
        const upperCaseMethod = method.toUpperCase();
        const sendsCsrfToken = request.sendsCsrfToken ?? (upperCaseMethod !== "GET" && upperCaseMethod !== "HEAD");

        if (sendsCsrfToken && this.heldCsrfToken === null)
        {
            await this.fetchCsrfToken();
        }

        const answer = await this.transport.send(path, {
            method: upperCaseMethod,
            headers: {
                "Accept": "application/json",
                "Sec-Fetch-Site": "same-origin",
                ...(request.json === undefined ? {} : { "Content-Type": "application/json" }),
                ...(sendsCsrfToken && this.heldCsrfToken !== null ? { [CsrfTokenNames.HEADER_NAME]: this.heldCsrfToken } : {}),
                ...(request.headers ?? {}),
            },
            ...(request.json === undefined ? {} : { body: JSON.stringify(request.json) }),
        });
        const answeredToken = this.transport.headersOf(answer).get(CsrfTokenNames.HEADER_NAME);

        if (answeredToken !== null)
        {
            this.heldCsrfToken = answeredToken;
        }

        return answer;
    }
}
