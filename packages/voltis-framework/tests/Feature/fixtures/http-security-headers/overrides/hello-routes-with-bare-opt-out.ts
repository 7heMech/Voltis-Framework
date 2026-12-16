// Composed over `minimal-app` as `modules/Hello/Interface/Routes/hello.routes.ts`.
import type { Router } from "#voltis/modules/Http/main";

// Routes for the security-header feature scenario. Keeps the base fixture's
// `registerHelloRoutes` export name — `HelloModule.boot()` imports it from
// this path — and both return plain JSON: the suite asserts response
// HEADERS, so the bodies only prove the route actually ran.
export function registerHelloRoutes(router: Router): void
{
    // GET /hello — an ordinary route: finalisation stamps the scenario's
    // configured security-header policy set-if-absent.
    router.get("/hello", (context) => {
        return context.response.json({ message: "hello" });
    });

    // GET /bare — the route-level full opt-out: finalisation must stamp NO
    // security headers on this route's responses.
    router.get("/bare", (context) => {
        return context.response.json({ message: "bare" });
    }).withoutSecurityHeaders();
}
