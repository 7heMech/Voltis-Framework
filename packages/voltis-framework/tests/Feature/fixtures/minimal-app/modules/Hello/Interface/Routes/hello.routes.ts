import type { Router } from "@voltis/modules/Http/main";

// Seed route for HTTP feature tests: GET /hello -> JSON. Mirrors the userland
// route-registration pattern (a register*Routes function called from the
// module's boot() hook). The next chat builds request/response coverage
// against routes like this one.
export function registerHelloRoutes(router: Router): void
{
    router.get("/hello", (context) => {
        return context.response.json({ message: "hello" });
    });
}
