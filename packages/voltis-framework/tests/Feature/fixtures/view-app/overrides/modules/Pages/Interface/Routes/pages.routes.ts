// Composed over `minimal-app` as `modules/Pages/Interface/Routes/pages.routes.ts`.
import { HttpStatus } from "@voltis/modules/Http/main";
import type { Router } from "@voltis/modules/Http/main";
import { FallbackPageView } from "../Views/FallbackPageView";
import { WelcomeView } from "../Views/WelcomeView";

// GET /welcome renders a view with the `name` query value; every other
// page request with no route gets the fallback page with a 404.
export function registerPagesRoutes(router: Router): void
{
    router.get("/welcome", (context) => {
        const visitorName = context.request.query.get("name");

        return context.response.view(WelcomeView, { visitorName: typeof visitorName === "string" ? visitorName : "visitor" });
    });

    router.get("/broken", () => {
        throw new Error("The broken route fails on purpose.");
    });

    router.fallback((context) => {
        return context.response.view(FallbackPageView, HttpStatus.NOT_FOUND);
    });
}
