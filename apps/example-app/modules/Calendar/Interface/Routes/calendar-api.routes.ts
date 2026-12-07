import type { Router } from 'voltis/http';
import { HttpGroup, HttpStatus, NotFoundException } from 'voltis/http';
import { Hash, Hasher, HashAlgorithm } from 'voltis/hashing';
import { ApplicationEnvironment, config } from 'voltis/config';
import { Mail } from 'voltis/mail';
import { EventReminderMail } from '@modules/Calendar/Application/Mail/EventReminderMail';
import { CalendarController } from '@modules/Calendar/Interface/Controllers/CalendarController';
import { CalendarAdminMiddleware } from '@modules/Calendar/Interface/Middleware/CalendarAdminMiddleware';
import { CalendarMiddlewareGroup } from '@modules/Calendar/Interface/Middleware/CalendarMiddlewareGroups';
import { CalendarThrottleMiddleware } from '@modules/Calendar/Interface/Middleware/CalendarThrottleMiddleware';

export function registerCalendarApiRoutes(router: Router): void
{
    // The routes that read. They demonstrate the CalendarAdmin composed group, which
    // expands to HttpGroup.Web + CalendarAdminMiddleware, so each has a session.
    router.group({
        prefix: '/api/calendar',
        middleware: [HttpGroup.Api, CalendarMiddlewareGroup.CalendarAdmin],
    }, (group) =>
    {
        group.get('/', CalendarController.index);
        group.get('/:id', CalendarController.show);

        // Demonstrates middleware params applied directly at the route level.
        // The export endpoint is more restricted — 5 exports per hour.
        group.get('/export', CalendarController.index)
            .middleware(CalendarThrottleMiddleware.with(5, '1h'));

        // Smoke route for the Hashing module. Exercises both the
        // password-hashing facade (Hash) and the general-purpose
        // facade (Hasher) so the e2e minified-build test can prove
        // that every surface of voltis/hashing — driver dispatch,
        // PHC inspection, HMAC, secure random, token gen/verify —
        // survives identifier mangling. Returns deterministic-shape
        // JSON the smoke test asserts against. Inline closure (no
        // controller method) because this is build-validation
        // scaffolding, not a real feature.
        //
        // Gated to APP_ENV=development: every invocation runs a full
        // Argon2id KDF at the OWASP-aligned baseline (~200 ms /
        // 64 MiB), with no authentication and no rate limit. Reachable
        // in any other deployed environment, this route would be a
        // trivial unauthenticated DoS vector — a `for i in {1..N}; do
        // curl …; done` exhausts the host. The e2e build smoke test
        // boots the minified bundle with APP_ENV=development (inherits
        // from the example-app's `.env`), so the validator still
        // exercises the route; every other environment gets a 404 from
        // the framework's exception handler chain.
        group.get('/hashing-smoke', async (context) =>
        {
            if (config<ApplicationEnvironment>('app.environment') !== ApplicationEnvironment.DEVELOPMENT)
            {
                throw new NotFoundException();
            }

            const plaintext = 'smoke-test-password';
            const stored = await Hash.make(plaintext);
            const inspectResult = Hash.inspect(stored);

            const tokenPair = Hasher.generateToken();

            return context.response.json({
                route: 'calendar.hashing-smoke',
                // Hash facade — driver dispatch + roundtrip.
                hash: {
                    algorithmPrefix: stored.startsWith('$argon2id$'),
                    verifyPositive: await Hash.verify(plaintext, stored),
                    verifyNegative: await Hash.verify('wrong-password', stored),
                    inspectAlgorithm: inspectResult.ok ? inspectResult.value.algorithm : null,
                    needsRehash: Hash.needsRehash(stored),
                    bcryptDriverDispatch: Hash.driver(HashAlgorithm.Bcrypt).algorithm,
                },
                // Hasher facade — digest, HMAC, random, tokens.
                hasher: {
                    // The canonical SHA-256 of "smoke" — pinning the
                    // bytes confirms the digest path didn't silently
                    // swap algorithms during minification.
                    sha256: Hasher.sha256('smoke'),
                    hmacSha512Length: Hasher.hmac('payload', 'secret').length,
                    randomBytesLength: Hasher.randomBytes(16).length,
                    randomStringLength: Hasher.randomString(16).length,
                    uuid: Hasher.randomUuid(),
                    token: {
                        tokenLength: tokenPair.token.length,
                        verifyPositive: Hasher.verifyToken(tokenPair.token, tokenPair.hash),
                        verifyNegative: Hasher.verifyToken('tampered-token', tokenPair.hash),
                    },
                    blake3: Hasher.blake3('smoke'),
                },
            });
        });

    });

    // The routes that change something. A script or `curl` calls these, with no
    // cookie and no page to carry a CSRF token, so they sit in a group with no
    // session: the web group's CSRF check would refuse every one of them. A route
    // a page of the app calls belongs in the web group instead, as the Vue
    // calendar page's routes under /action/calendar are.
    router.group({
        prefix: '/api/calendar',
        middleware: [HttpGroup.Api, CalendarAdminMiddleware],
    }, (group) =>
    {
        group.post('/', CalendarController.store);

        // Queues SyncCalendarJob with a one-minute delay. The e2e build smoke
        // posts here to prove a job and a queued listener run from the
        // minified bundle under the sync driver:
        //   curl -X POST .../api/calendar/sync/google       -> 202, synced
        //   curl -X POST .../api/calendar/sync/outlook      -> 202, dropped by the kernel's handler
        //   curl -X POST .../api/calendar/sync/unavailable  -> 503, its failed() hook run
        // Under the database driver every call answers 202, and a worker
        // gives `unavailable` five attempts before it fails.
        group.post('/sync/:provider', CalendarController.queueSync);

        // Sends the event reminder through the default mailer: a mail class
        // built by the framework, with a service injected, an HTML body from
        // a mail view and a text body. With MAIL_MAILER=log, the default, it
        // is written to the app's log and nothing is sent:
        //   curl -X POST .../api/calendar/mail/reminder  -> 200, the message's id
        //
        // Gated to APP_ENV=development: it takes no login and no rate limit,
        // so anywhere else it would let anybody make the app send mail.
        group.post('/mail/reminder', async (context) =>
        {
            if (config<ApplicationEnvironment>('app.environment') !== ApplicationEnvironment.DEVELOPMENT)
            {
                throw new NotFoundException();
            }

            const sentMail = await Mail.to({ address: 'ada@example.com', name: 'Ada Lovelace' }).send(EventReminderMail, {
                eventId: '42',
                title: 'Design review',
                minutesUntilStart: 45,
            });

            return context.response.json({
                route: 'calendar.mail-reminder',
                messageId: sentMail.messageId,
                accepted: sentMail.accepted,
                rejected: sentMail.rejected,
            });
        });

        // Queues the same mail, so a queue worker sends it and this request
        // does not wait for the mail server. The queue stores the mail class
        // and its props, and the worker builds the mail when it sends it.
        // Under the sync queue connection, the default, it is sent before
        // the response:
        //   curl -X POST .../api/calendar/mail/reminder/queued  -> 202
        //
        // Gated to APP_ENV=development, as the route above is.
        group.post('/mail/reminder/queued', async (context) =>
        {
            if (config<ApplicationEnvironment>('app.environment') !== ApplicationEnvironment.DEVELOPMENT)
            {
                throw new NotFoundException();
            }

            await Mail.to({ address: 'ada@example.com', name: 'Ada Lovelace' }).queue(EventReminderMail, {
                eventId: '42',
                title: 'Design review',
                minutesUntilStart: 45,
            });

            return context.response.json({ route: 'calendar.mail-reminder-queued', queued: true }, HttpStatus.ACCEPTED);
        });

        group.delete('/:id', CalendarController.destroy);
    });
}
