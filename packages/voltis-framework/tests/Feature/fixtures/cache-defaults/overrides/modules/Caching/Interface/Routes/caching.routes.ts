// Composed over `minimal-app` as `modules/Caching/Interface/Routes/caching.routes.ts`.
import { Cookie } from "#voltis/modules/Http/Cookies/Cookie";
import { CacheControl } from "#voltis/modules/Http/Headers/CacheControl";
import type { Router } from "#voltis/modules/Http/main";

/** Routes whose cache headers the cache-defaults feature suite reads over a socket. */
export function registerCachingRoutes(router: Router): void
{
    router.get("/cache/plain", (context) => context.response.json({ ok: true }));
    router.get("/cache/public", (context) => context.response.json({ ok: true }).cacheControl(CacheControl.public().maxAge(60)));
    router.get("/cache/public-with-cookie", (context) => context.response
        .json({ ok: true })
        .cookie(Cookie.create("theme", "dark").plain())
        .cacheControl(CacheControl.public().maxAge(60).sharedMaxAge(600))
        .cdnCacheControl(CacheControl.public().maxAge(300)));
}
