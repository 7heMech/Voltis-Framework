// Composed over `live-app` as `modules/SessionProbe/Interface/Routes/session-probe.routes.ts`.
import { CacheControl } from "@voltis/modules/Http/Headers/CacheControl";
import type { Router } from "@voltis/modules/Http/main";
import { SessionLockMiddleware, SessionMiddleware, SessionSchema } from "@voltis/modules/Session/main";

const ProbeSession = SessionSchema.define("probe", { visits: SessionSchema.value<number>() });

/**
 * The routes the session's assembled live suite drives over a socket:
 * writing and reading the session, signing in, a slow write a revocation
 * can overlap, responses declared public, an error after a write, and an
 * increment with and without the lock.
 */
export function registerSessionProbeRoutes(router: Router): void
{
    router.get("/plain", (context) => context.response.json({ ok: true }));

    router.group({ prefix: "/s", middleware: [SessionMiddleware] }, (group) =>
    {
        group.post("/write", (context) =>
        {
            const visits = (context.session.get(ProbeSession.visits) ?? 0) + 1;

            context.session.put(ProbeSession.visits, visits);

            return context.response.json({ visits: visits });
        });
        group.get("/read", (context) => context.response.json({ visits: context.session.get(ProbeSession.visits) ?? null }));
        group.post("/sign-in", (context) =>
        {
            context.session.attachUser(Number(context.request.header("X-User-Id")));

            return context.response.json({ ok: true });
        });
        group.post("/slow-write", async (context) =>
        {
            context.session.put(ProbeSession.visits, 999);
            await Bun.sleep(400);

            return context.response.json({ visits: 999 });
        });
        group.get("/public-with-write", (context) =>
        {
            context.session.put(ProbeSession.visits, 7);

            return context.response
                .json({ ok: true })
                .cacheControl(CacheControl.public().maxAge(60).sharedMaxAge(600))
                .cdnCacheControl(CacheControl.public().maxAge(300))
                .setHeader("Surrogate-Control", "max-age=300");
        });
        group.get("/public-read", (context) => context.response
            .json({ visits: context.session.get(ProbeSession.visits) ?? null })
            .cacheControl(CacheControl.public().maxAge(60))
            .cdnCacheControl(CacheControl.public().maxAge(300)));
        group.get("/throw-after-write", (context) =>
        {
            context.session.put(ProbeSession.visits, 41);

            throw new Error("The handler failed after writing the session.");
        });
        group.post("/locked-increment", async (context) =>
        {
            const visits = context.session.get(ProbeSession.visits) ?? 0;

            await Bun.sleep(150);
            context.session.put(ProbeSession.visits, visits + 1);

            return context.response.json({ visits: visits + 1 });
        }).middleware(SessionLockMiddleware);
        group.post("/unlocked-increment", async (context) =>
        {
            const visits = context.session.get(ProbeSession.visits) ?? 0;

            await Bun.sleep(150);
            context.session.put(ProbeSession.visits, visits + 1);

            return context.response.json({ visits: visits + 1 });
        });
    });
}
