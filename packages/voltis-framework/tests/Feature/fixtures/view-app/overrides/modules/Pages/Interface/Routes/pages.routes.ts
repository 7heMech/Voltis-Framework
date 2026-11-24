// Composed over `minimal-app` as `modules/Pages/Interface/Routes/pages.routes.ts`.
import { HttpStatus } from "@voltis/modules/Http/main";
import type { Router } from "@voltis/modules/Http/main";
import { AssetsPageView } from "../Views/AssetsPageView";
import { FallbackPageView } from "../Views/FallbackPageView";
import { LinksView } from "../Views/LinksView";
import { WelcomeView } from "../Views/WelcomeView";

// The views scenario's routes: pages rendered by views, a route that
// throws, the routes a suite sends other methods to, a form's redirect
// back, and the fallback, which answers every other page request with a
// 404.
export function registerPagesRoutes(router: Router): void
{
    // A page with a value from the request, which must be escaped, and an
    // inline style, which must carry the response's nonce.
    router.get("/welcome", (context) => {
        const visitorName = context.request.query.get("name");

        return context.response.view(WelcomeView, { visitorName: typeof visitorName === "string" ? visitorName : "visitor" });
    }).name("pages.welcome");

    // A page whose links are written by the view's link helpers.
    router.get("/links", (context) => {
        return context.response.view(LinksView);
    });

    // A page that loads a front-end entry through assets().
    router.get("/assets-page", (context) => {
        return context.response.view(AssetsPageView);
    });

    router.get("/broken", () => {
        throw new Error("The broken route fails on purpose.");
    });

    // A path with a POST route only, so a GET to it is a 405 and never the
    // fallback's.
    router.post("/submit", (context) => {
        return context.response.json({ received: true });
    });

    // One path for two methods, each answering with the route it reached,
    // the method the request is handled as, and the method that was sent.
    router.post("/spoofed", (context) => {
        return context.response.json({ route: "POST", method: context.request.method, sentMethod: context.request.sentMethod });
    });

    router.put("/spoofed", (context) => {
        return context.response.json({ route: "PUT", method: context.request.method, sentMethod: context.request.sentMethod });
    });

    // A form's POST that goes back to the page it came from, or to its
    // fallback when the Referer names no page.
    router.post("/back", (context) => {
        return context.redirect.back({ fallback: "/form-fallback" });
    });

    router.fallback((context) => {
        return context.response.view(FallbackPageView, HttpStatus.NOT_FOUND);
    });
}
