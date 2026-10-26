import { Clock, Duration } from 'voltis/datetime';
import { Context, Controller, HttpResponse, HttpStatus, UrlGenerator, bindController } from 'voltis/http';

/**
 * Worked examples of every outbound-URL entry point. `UrlGenerator` is injected
 * by the container — the same constructor injection any service uses.
 */
export class LinkControllerDefinition extends Controller
{
    public static readonly displayName: string = 'LinkController';

    private readonly urls: UrlGenerator;

    public constructor(urls: UrlGenerator)
    {
        super();
        this.urls = urls;
    }

    /**
     * One endpoint that exercises every generator and returns the results as
     * JSON — the quickest way to see what each helper produces.
     */
    public async index(context: Context): Promise<HttpResponse>
    {
        return context.response.json({
            // Named-route generation (absolute by default; extra params become query).
            route: this.urls.route('links.profile', { id: 42 }),
            relative: this.urls.route('links.profile', { id: 42 }, { absolute: false }),
            withQuery: this.urls.route('links.profile', { id: 42, tab: 'bio' }),

            // Arbitrary path + query.
            to: this.urls.to('/links/whereami', { ref: 'showcase' }),

            // Controller-action URL — resolved from the action reference, no name needed.
            action: this.urls.action(LinkController.profile, { id: 7 }),

            // Signed URLs — tamper-evident; the temporary one expires in 30 minutes.
            signedDownload: this.urls.signedRoute('links.download', { file: 'report.pdf' }),
            temporaryDownload: this.urls.temporarySignedRoute(
                'links.download',
                Clock.now().plus(Duration.ofMinutes(30)),
                { file: 'report.pdf' }
            ),
            signedVerify: this.urls.signedRoute('links.verify', { file: 'report.pdf' }),

            // Fluent Uri — adapt a generated URL immutably.
            uri: this.urls.routeUri('links.profile', { id: 9 }).withFragment('bio').toString(),
        });
    }

    public async profile(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ route: 'links.profile', id: context.request.params.id });
    }

    public async dashboard(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ route: 'links.dashboard' });
    }

    /**
     * Redirect to a named route — a 302 with a generated `Location`, via the
     * fluent redirector reached from the context.
     */
    public async goToDashboard(context: Context): Promise<HttpResponse>
    {
        return context.redirect.route('links.dashboard');
    }

    /**
     * Route introspection — the matched route's name, a pattern check, and the
     * current request URL as a fluent {@link Uri}.
     */
    public async whereAmI(context: Context): Promise<HttpResponse>
    {
        return context.response.json({
            routeName: context.request.route?.name,
            isLinksRoute: context.request.routeIs('links.*'),
            currentUri: context.request.uri().toString(),
        });
    }

    /**
     * Protected by the `signed` middleware: a missing, tampered, or expired
     * signature is rejected with 403 before this runs, so reaching here means
     * the signature is valid.
     */
    public async download(context: Context): Promise<HttpResponse>
    {
        return context.response.json({ route: 'links.download', file: context.request.params.file });
    }

    /**
     * The manual alternative to the `signed` middleware — verify inline and own
     * the failure response. Use this when you want control over the rejection
     * rather than the middleware's blanket 403.
     */
    public async verify(context: Context): Promise<HttpResponse>
    {
        if (this.urls.hasValidSignature(context.request) === false)
        {
            return context.response.json({ error: 'invalid or expired signature' }, HttpStatus.FORBIDDEN);
        }

        return context.response.json({ route: 'links.verify', file: context.request.params.file, verified: true });
    }
}

export const LinkController = bindController(LinkControllerDefinition);
