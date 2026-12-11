import type { Router } from "#voltis/modules/Http/main";
import { ValidateSignatureMiddleware } from "#voltis/modules/Http/main";

// Named routes for the URL-generation feature suite. Mirrors the userland
// route-registration pattern (a register*Routes function called from the
// module's boot() hook), using the named-route + signed-route shapes the
// assembled-surface tests drive over the wire.
export function registerLinkRoutes(router: Router): void
{
    // Named target route for reverse routing — urls.route("profile", { id }).
    router.get("/profile/:id", (context) => {
        return context.response.json({ id: context.request.params.id });
    }).name("profile");

    // Redirect to the named profile route. Proves context.redirect threading
    // through the real server: the handler returns context.redirect.route(...),
    // which resolves through the UrlGenerator against app.url and sets a 302
    // Location header.
    router.get("/go", (context) => {
        return context.redirect.route("profile", { id: 7 });
    }).name("go");

    // Signed route guarded by the framework's signature middleware — the
    // ValidateSignatureMiddleware reference is resolved through the container,
    // which threads in the UrlGenerator dependency.
    router.get("/download/:file", (context) => {
        return context.response.json({ file: context.request.params.file });
    })
        .name("download")
        .middleware(ValidateSignatureMiddleware);
}
