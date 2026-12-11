import type { Router } from "#voltis/modules/Http/main";

/**
 * One instant route so the detached instance serves genuinely routed
 * traffic — the launch and status probes accept any HTTP status, but a real
 * route keeps the fixture the shape of a real app rather than a bare
 * 404-only listener.
 */
export function registerGreetingRoutes(router: Router): void
{
    router.get("/hello", (context) => {
        return context.response.json({ message: "hello from the detached server" });
    });
}
