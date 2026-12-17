import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { Clock, FrozenClock, Instant } from "voltis/datetime";
import { HttpStatus } from "#voltis/modules/Http/Enums/HttpStatus";
import { MiddlewareGlobalRegistry } from "#voltis/modules/Http/Middleware/MiddlewareGlobalRegistry";
import { Router } from "#voltis/modules/Http/Routing/Router";
import { createRequestContext } from "#voltis/modules/Testing/Internal/Http/MiddlewareTestHelpers";
import { createTestHttpKernel } from "#voltis/modules/Testing/Internal/Http/HttpKernelTestHelpers";
import { createTestServiceContainer } from "#voltis/modules/Testing/Internal/Container/TestContainerHelpers";

/**
 * RFC 7231 §7.1.1.2: "An origin server MUST send a Date header field
 * in all responses, except in these cases [§5xx with no current time
 * available]." The framework stamps the `Date` header automatically
 * in `HttpKernel.finaliseResponse` so userland never has to remember,
 * and so the value is captured at response finalisation time rather
 * than at request entry time.
 *
 * The stamp reads `Clock.now()` so tests can freeze the clock to
 * assert on the exact header value. The kernel formats the value once
 * a second and reuses it within that second, so one case answers
 * several requests on one kernel with the clock moved between them,
 * forwards and back. Userland intent always wins — a handler that sets
 * `Date` explicitly keeps its value (the spec MUST is satisfied as
 * long as *a* Date header is on the wire).
 */

const FROZEN_INSTANT_ISO = "2024-06-15T12:00:00Z";
const FROZEN_INSTANT_IMF = "Sat, 15 Jun 2024 12:00:00 GMT";

beforeEach(() =>
{
    Clock.bind(new FrozenClock(Instant.fromIso(FROZEN_INSTANT_ISO)));
});

afterEach(() =>
{
    Clock.restore();
});

describe("HttpKernel response Date header (RFC 7231 §7.1.1.2)", () =>
{
    test("stamps Date in IMF-fixdate form on a successful handler response", async () =>
    {
        // Smoke test: the canonical happy path. A handler that
        // returns a plain response must emerge with a Date header
        // matching the frozen clock's IMF-fixdate rendering. If this
        // pin breaks, either the stamping moved off the kernel or
        // the framework started emitting a non-IMF-fixdate form.
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        router.get("/resource", (context) => {
            return context.response.text("ok");
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/resource"));

        expect(response.headers.get("Date")).toBe(FROZEN_INSTANT_IMF);
    });

    test("stamps Date on 404 Not Found responses too — every outbound response, not just success", async () =>
    {
        // The MUST clause applies to "all responses". 404 / 405 /
        // redirects all flow through finaliseResponse, so they all
        // pick up the stamp. Pinning the 404 path covers the most
        // commonly missed branch.
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/missing"));

        expect(response.status).toBe(HttpStatus.NOT_FOUND);
        expect(response.headers.get("Date")).toBe(FROZEN_INSTANT_IMF);
    });

    test("does not overwrite a Date header the handler set explicitly (userland intent wins)", async () =>
    {
        // A proxying handler echoing an upstream Date, or a test
        // pinning a specific timestamp, sets the header itself. The
        // framework default must defer — the spec only requires
        // *a* Date header, not the framework's own reading. If this
        // pin breaks, the stamp logic stopped checking for an
        // existing header and started clobbering caller intent.
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        const userlandDate = "Sun, 06 Nov 1994 08:49:37 GMT";

        router.get("/proxy", (context) => {
            context.response.setHeader("Date", userlandDate);
            return context.response.text("proxied");
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/proxy"));

        expect(response.headers.get("Date")).toBe(userlandDate);
    });

    test("response.date(instant) is honoured end-to-end — the typed setter survives the auto-stamp", async () =>
    {
        // The typed setter `response.date(instant)` is the supported
        // way to override the auto-stamp with an Instant rather than
        // a raw string. This test pins the round trip: handler calls
        // .date(...), kernel finalises, the explicit value reaches
        // the wire. A regression where the auto-stamp clobbered the
        // typed setter would surface here.
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        const pinnedInstant = Instant.fromIso("1994-11-06T08:49:37Z");

        router.get("/typed-override", (context) => {
            return context.response.text("proxied").date(pinnedInstant);
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/typed-override"));

        expect(response.headers.get("Date")).toBe("Sun, 06 Nov 1994 08:49:37 GMT");
    });

    test("response.lastModified(instant) and response.expires(instant) emit IMF-fixdate end-to-end", async () =>
    {
        // The other two typed setters don't go through the auto-stamp
        // path (the kernel doesn't auto-set Last-Modified or Expires)
        // but they still need to survive the response pipeline
        // unchanged. Pinning the end-to-end values guards against a
        // regression in finaliseResponse that mutated additional
        // headers.
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        const updatedAt = Instant.fromIso("2024-06-15T12:00:00Z");
        const expiresAt = Instant.fromIso("2024-06-15T13:00:00Z");

        router.get("/cacheable", (context) => {
            return context.response
                .json({ id: 1 })
                .lastModified(updatedAt)
                .expires(expiresAt);
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/cacheable"));

        expect(response.headers.get("Last-Modified")).toBe("Sat, 15 Jun 2024 12:00:00 GMT");
        expect(response.headers.get("Expires")).toBe("Sat, 15 Jun 2024 13:00:00 GMT");
    });

    test("the stamped Date reflects the moment of response finalisation, not request entry", async () =>
    {
        // The stamp is taken inside finaliseResponse — after the
        // handler runs. A handler that travels time (frequently
        // useful in long-running orchestrations and tests) sees its
        // post-handler Clock reading reflected in the header. This
        // matches HTTP intermediaries' expectation that Date reads
        // close to when the response left the server.
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        const handlerCompletionIso = "2024-06-15T12:00:30Z";
        const handlerCompletionImf = "Sat, 15 Jun 2024 12:00:30 GMT";

        router.get("/slow", (context) => {
            Clock.bind(new FrozenClock(Instant.fromIso(handlerCompletionIso)));
            return context.response.text("done");
        });
        router.compile(createTestServiceContainer());

        const response = await httpKernel.handle(createRequestContext("/slow"));

        expect(response.headers.get("Date")).toBe(handlerCompletionImf);
    });

    test("one kernel's Date follows the clock from response to response, within a second, into the next and back", async () =>
    {
        // The kernel keeps the value it formatted for the current second.
        // A value kept past its second would send every later response
        // the time of an earlier one, so each request here moves the
        // clock first and reads the header the same kernel stamps.
        const router = new Router();
        const middlewareGlobalRegistry = new MiddlewareGlobalRegistry();
        const httpKernel = createTestHttpKernel(router, middlewareGlobalRegistry);

        router.get("/resource", (context) => {
            return context.response.text("ok");
        });
        router.compile(createTestServiceContainer());

        const stampedDateAt = async (instantIso: string): Promise<string | null> =>
        {
            Clock.bind(new FrozenClock(Instant.fromIso(instantIso)));
            const response = await httpKernel.handle(createRequestContext("/resource"));

            return response.headers.get("Date");
        };

        expect(await stampedDateAt("2024-06-15T12:00:00.100Z")).toBe("Sat, 15 Jun 2024 12:00:00 GMT");
        expect(await stampedDateAt("2024-06-15T12:00:00.900Z")).toBe("Sat, 15 Jun 2024 12:00:00 GMT");
        expect(await stampedDateAt("2024-06-15T12:00:01.000Z")).toBe("Sat, 15 Jun 2024 12:00:01 GMT");
        expect(await stampedDateAt("2024-06-15T11:59:59.999Z")).toBe("Sat, 15 Jun 2024 11:59:59 GMT");
    });
});
