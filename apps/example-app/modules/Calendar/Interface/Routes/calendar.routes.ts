import type { Router } from 'voltis/http';
import { Cookie, HttpGroup, MediaType, NotFoundException } from 'voltis/http';
import { ByteSize } from 'voltis/utilities';
import { Instant } from 'voltis/datetime';
import { RequestLoggingMiddleware } from 'voltis/logging';
import { app } from 'voltis/system';
import { GetEventsHandler } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsHandler';
import { CalendarController } from '@modules/Calendar/Interface/Controllers/CalendarController';
import { MailDemoController } from '@modules/Calendar/Interface/Controllers/MailDemoController';
import { SubscriptionController } from '@modules/Calendar/Interface/Controllers/SubscriptionController';
import { calendarPages } from '@modules/Calendar/Interface/Routes/calendar.pages';
import { AppShellController } from '@shared/Interface/Controllers/AppShellController';
import { Calendar, calendar } from '@modules/Calendar/Interface/Facades/Calendar';
import { Visit, visit } from '@modules/Calendar/Interface/Facades/Visit';
import { GetEventsQuery } from '@modules/Calendar/Application/Queries/GetEvents/GetEventsQuery';
import { CalendarMiddlewareAlias } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareAliases';

export function registerCalendarRoutes(router: Router): void
{
    // Health-check route — plain function handler (no controller needed) that
    // opts out of request logging via .withoutMiddleware(). Health probes are
    // the canonical use case: they fire constantly from load balancers and
    // orchestrators, so adding a log entry per probe is pure noise. The route
    // still runs through every other global middleware — only the named
    // middleware is skipped. See docs/system/kernels.md → "Opting routes out
    // of global middleware".
    router.get('/health', (context) =>
    {
        return context.response.json({ status: 'ok' });
    }).withoutMiddleware(RequestLoggingMiddleware);

    // Error-page showcase: this handler always throws, so navigating here in a
    // browser (Accept: text/html) renders an HTML error page, while an API
    // client (Accept: application/json) receives the JSON { code, message }
    // envelope — the same exception, negotiated. The page is the app's own
    // 404 view, which bootstrap/HttpKernel.ts maps to the status; with no
    // view mapped it would be the framework's built-in page.
    router.get('/error-404-demo', () =>
    {
        throw new NotFoundException(
            "There's nothing at this address. This page is the app's own 404 view, shown with the exception's message.",
        );
    });

    // Content-negotiation showcase — one endpoint, three representations.
    // context.respondTo() picks the branch matching the client's Accept header
    // and runs ONLY that one (the other branches never execute):
    //   curl -H 'Accept: application/json' .../negotiated  -> JSON
    //   curl -H 'Accept: text/html'        .../negotiated  -> HTML
    //   curl -H 'Accept: application/xml'  .../negotiated  -> XML
    //   no Accept (or Accept: */*)                         -> the first branch listed (JSON)
    //   curl -H 'Accept: application/pdf'  .../negotiated  -> 406 Not Acceptable
    router.get('/negotiated', async (context) =>
    {
        const article = {
            id: 1,
            title: 'Content negotiation in Voltis',
            tags: ['http', 'content-negotiation'],
        };

        return await context.respondTo({
            json: () => context.response.json(article),
            html: () => context.response.html(
                `<!doctype html><title>${article.title}</title>`
                + `<h1>${article.title}</h1><p>Article #${article.id}</p>`,
            ),
            xml: () => context.response.xml({ article }),
        });
    });

    // .produces() showcase — this endpoint can only emit JSON, so the kernel
    // rejects any client whose Accept cannot take JSON with a 406 *before* the
    // handler runs (no work wasted producing a representation the client can't use):
    //   curl -H 'Accept: application/json' .../produces-demo  -> 200 JSON
    //   curl -H 'Accept: text/html'        .../produces-demo  -> 406 (handler never runs)
    //   no Accept                                             -> 200 (indifferent clients always pass)
    router.get('/produces-demo', (context) =>
    {
        return context.response.json({
            format: 'json-only',
            note: 'This route declares .produces(MediaType.Json); a text/html client receives a 406.',
        });
    }).produces(MediaType.Json);

    // Body-size limit showcase — overrides the global `http.maxBodySize`
    // (16 MiB default) with a deliberately tiny 1 KiB cap and echoes how
    // many bytes it read. The e2e build smoke (scripts/e2e-build-smoke-test.ts)
    // posts over and under the cap to prove the per-route limit survives
    // minification end-to-end:
    //   curl -X POST -d '{"note":"small"}' .../body-limit-demo  -> 200 { receivedBytes: … }
    //   curl -X POST -d @too-big.json      .../body-limit-demo  -> 413 payload_too_large
    router.post('/body-limit-demo', async (context) =>
    {
        const bodyText = await context.request.text();

        return context.response.json({ receivedBytes: bodyText.length });
    }).maxBodySize(ByteSize.kibibytes(1));

    // Cookie showcase — the three secure-by-default protection modes. GET
    // .../cookie-demo SETS the cookies; GET .../cookie-read reads them back.
    // On the wire "cart" is an opaque encrypted token, yet the handler reads
    // back the plain value; "theme" is signed (readable by the client but
    // tamper-evident); "consent" is written with .plain() and
    // .httpOnly(false), so a script in the page can read and change it.
    // The server reads its value back with request.cookie() because
    // config/http.ts names it in http.cookies.except: a plain cookie whose
    // name is not listed there reads as absent. Every other cookie is
    // HttpOnly, and every cookie is SameSite=Lax by default (and Secure in
    // production). See docs/core-concepts/http/cookies.md:
    //   curl -i .../cookie-demo                       -> 3x Set-Cookie
    //   curl -i -b "$COOKIES_FROM_ABOVE" .../cookie-read  -> values decrypted / verified / as sent
    router.get('/cookie-demo', (context) =>
    {
        return context.response
            .cookie('cart', 'cart-42')                          // encrypted by default
            .cookie(Cookie.create('theme', 'dark').signed())    // readable + tamper-evident
            .cookie(Cookie.create('consent', 'accepted').plain().httpOnly(false))   // plain, for a script in the page
            .json({ set: ['cart (encrypted)', 'theme (signed)', 'consent (plain)'] });
    });

    router.get('/cookie-read', async (context) =>
    {
        const { request } = context;

        return context.response.json({
            cart:  (await request.cookie('cart')) ?? null,            // decrypted, null if absent/tampered
            theme: (await request.signedCookie('theme')) ?? null,     // verified, null if tampered
            consent: (await request.cookie('consent')) ?? null,       // plain: the value as the browser sent it
            cookieCount: request.cookieCount(),
        });
    });

    // Facade showcase — the Calendar facade (Interface/Facades/Calendar.ts)
    // fronts the SAME GetEventsHandler instance that CalendarController
    // constructor-injects (registered as a singleton in
    // CalendarModule.register(), so every access path shares one graph);
    // CalendarModule.boot() binds it before the server accepts requests.
    // A plain-function handler has no constructor to
    // inject into — exactly the call site facades exist for. viaFacade uses
    // the static form, viaCuratedStatic and viaCuratedStaticNarrow the
    // argument-translating hand-typed static (the facade builds the
    // GetEventsQuery; the narrow range excludes the first stub event, so
    // the arguments are observably flowing through), and viaHelper the
    // camelCase twin — every path reaches one bound service. See
    // docs/core-concepts/facades-and-helpers.md:
    //   curl .../calendar-facade-demo  -> every access path's payload + instanceShared: true
    router.get('/calendar-facade-demo', async (context) =>
    {
        // instanceShared pins the dual-surface guarantee: the facade's
        // bound handler and a container resolution are the SAME object,
        // which only holds while GetEventsHandler stays registered as a
        // singleton in CalendarModule.register().
        return context.response.json({
            viaFacade: await Calendar.events(),
            viaCuratedStatic: await Calendar.eventsBetween(Instant.fromIso('2026-06-01T00:00:00Z'), Instant.fromIso('2026-06-30T00:00:00Z')),
            viaCuratedStaticNarrow: await Calendar.eventsBetween(Instant.fromIso('2026-06-02T00:00:00Z'), Instant.fromIso('2026-06-30T00:00:00Z')),
            viaHelper: await calendar().handle(new GetEventsQuery()),
            instanceShared: (await app().container.resolve(GetEventsHandler)) === Calendar.current(),
        });
    });

    // Request-scope showcase — the request-scoped Visit facade
    // (Interface/Facades/Visit.ts) read three ways from a plain closure:
    // the curated static, current(), and the camelCase helper twin. All
    // three resolve through the request scope the kernel opens around this
    // dispatch, so within one request every read returns the SAME
    // CalendarVisit (one token), while a second request gets a fresh one —
    // nothing threads request state here; the facade reaches it ambiently.
    //   curl .../calendar-request-scope        -> { firstToken, secondToken, helperToken } (all equal)
    //   curl again                              -> a different token
    router.get('/calendar-request-scope', async (context) =>
    {
        const firstToken = await Visit.token();
        const secondToken = (await Visit.current()).token();
        const helperToken = (await visit()).token();

        return context.response.json({
            firstToken: firstToken,
            secondToken: secondToken,
            helperToken: helperToken,
        });
    });

    // Trusted-proxy diagnostics — echoes the request's resolved facts so the
    // e2e build smoke (scripts/e2e-build-smoke-test.ts) can assert proxy-aware
    // resolution end-to-end through the MINIFIED bundle: that the
    // ForwardedHeaderResolver is DI-registered + threaded, the trust gate holds,
    // and the host firewall fires. Harmless on the default direct path — it just
    // reports the socket peer and the request's own scheme / host.
    router.get('/_diagnostics/request', (context) =>
    {
        const { request } = context;

        return context.response.json({
            rawIp: request.rawIp,
            clientIp: request.clientIp(),
            clientIps: request.clientIps(),
            scheme: request.scheme(),
            secure: request.secure(),
            host: request.host(),
            port: request.port(),
            path: request.path,
            full: request.url.full(),
            basePath: request.url.basePath,
            segments: request.url.segments(),
        });
    });

    // Bracket-notation input-expansion diagnostics — CalendarController.echoExpandedInput
    // echoes the parsed body and query exactly as the framework expanded them, so the
    // e2e build smoke (scripts/e2e-build-smoke-test.ts) can prove the expansion wiring
    // survives the MINIFIED bundle end-to-end. One action backs GET (query string) and
    // POST (form body).
    router.get('/_diagnostics/expand', CalendarController.echoExpandedInput);
    router.post('/_diagnostics/expand', CalendarController.echoExpandedInput);

    // Form-aware validate() diagnostics — CalendarController.echoValidatedEvent runs
    // CreateEventRequest over the posted body (form-encoded or JSON) and echoes the
    // validated payload, so the e2e build smoke can prove schema-guided form coercion
    // survives the MINIFIED bundle end-to-end.
    router.post('/_diagnostics/validate-form', CalendarController.echoValidatedEvent);

    // The calendar, a Vue application. Demonstrates consuming HttpGroup.Web
    // (shared stack) and the CalendarAuth alias together via the group
    // options object. Both keys are expanded to flat middleware at compile time.
    router.group({
        middleware: [HttpGroup.Web, CalendarMiddlewareAlias.CalendarAuth],
    }, (group) =>
    {
        // Its pages. Each address answers with the shell the Vue application
        // starts in, and the Vue router shows the page the address names. The
        // addresses come from calendar.pages.ts, which the Vue router reads too.
        // An address with no route here gets the same shell with a 404, from
        // the fallback route in shared/Interface/Routes/site.routes.ts.
        group.get(calendarPages.index, AppShellController.show).name('calendar.index');
        group.get(calendarPages.show, CalendarController.showPage).name('calendar.show');

        // What the pages read, under /data, and what they change, under
        // /action: JSON routes the pages call through voltis/client. Keeping
        // them apart from the pages' own addresses means no address has to
        // answer both a page and JSON.
        group.get('/data/calendar/events', CalendarController.index).name('calendar.events');
        group.get('/data/calendar/events/:id', CalendarController.event).name('calendar.events.show');
        group.post('/action/calendar/events', CalendarController.store).name('calendar.events.store');
        group.delete('/action/calendar/events/:id', CalendarController.destroy).name('calendar.events.destroy');
    });

    // A server-rendered form beside the Vue application: the page and the
    // route its form posts to share an address. They are in the web group
    // because the form reads the session, for its CSRF token and for the
    // messages and input a failed validation flashes.
    router.group({ middleware: [HttpGroup.Web] }, (group) =>
    {
        group.get('/subscribe', SubscriptionController.show).name('calendar.subscribe');
        group.post('/subscribe', SubscriptionController.store).name('calendar.subscribe.store');

        // The mail demo: a page that shows the event reminder as it would
        // be sent, with the email's HTML body in a frame of its own, and
        // two buttons that send it. Opening the page sends nothing. Each
        // route answers only under APP_ENV=development.
        group.get('/mail-demo', MailDemoController.show).name('calendar.mail-demo');
        group.get('/mail-demo/preview', MailDemoController.previewFrame).name('calendar.mail-demo.preview');
        group.post('/mail-demo/send', MailDemoController.sendNow).name('calendar.mail-demo.send');
        group.post('/mail-demo/queue', MailDemoController.queueForLater).name('calendar.mail-demo.queue');
    });
}

