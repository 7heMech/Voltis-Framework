import type { Router } from "@voltis/modules/Http/main";
import { CookieController } from "../Controllers/CookieController";

// Routes exercised by the cookie feature suite. Each maps to a
// CookieController action so the request flows through the real
// controller-resolution path and the assembled cookie read/write surface,
// not a plain closure.
export function registerCookieRoutes(router: Router): void
{
    // GET /cookies/set-session — queues an encrypted default `session` cookie.
    router.get("/cookies/set-session", CookieController.setSession);

    // GET /cookies/read-session — reads `session` back via the decrypt path.
    router.get("/cookies/read-session", CookieController.readSession);

    // GET /cookies/set-signed — queues an explicitly signed `flag` cookie.
    router.get("/cookies/set-signed", CookieController.setSigned);

    // GET /cookies/read-signed — verifies `flag` back via the signed path.
    router.get("/cookies/read-signed", CookieController.readSigned);

    // GET /cookies/set-plain — queues an excepted (plaintext) `XSRF-TOKEN`.
    router.get("/cookies/set-plain", CookieController.setPlain);

    // GET /cookies/read-plain — reads the excepted cookie back raw.
    router.get("/cookies/read-plain", CookieController.readPlain);

    // GET /cookies/expire-session — queues the `session` cookie for deletion.
    router.get("/cookies/expire-session", CookieController.expireSession);
}
