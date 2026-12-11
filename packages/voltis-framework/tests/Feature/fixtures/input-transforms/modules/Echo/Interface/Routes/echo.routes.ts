import type { Router } from "#voltis/modules/Http/main";
import { ConvertEmptyStringsToNull } from "#voltis/modules/Http/main";
import { EchoController } from "../Controllers/EchoController";

// Routes exercised by the input-transform feature suite. Each maps to an
// EchoController action that echoes `request.body.all()`, so the request flows
// through the real controller-resolution path and the assembled input-transform
// pipeline rather than a plain closure.
export function registerEchoRoutes(router: Router): void
{
    // POST /echo — the full global transform stack applies: TrimStrings then
    // ConvertEmptyStringsToNull, in the kernel's declared order.
    router.post("/echo", EchoController.echo);

    // POST /echo/keep-empty — opts OUT of ConvertEmptyStringsToNull, so an empty
    // field stays "" (TrimStrings may still apply). Proves per-route exclusion
    // reaches the parsed body end to end over a real request.
    router
        .post("/echo/keep-empty", EchoController.echoWithoutEmptyToNull)
        .withoutInputTransform(ConvertEmptyStringsToNull);

    // POST /echo/marked — used by the DI feature case. The kernel under test
    // lists PrefixMarkedField, a transform with a required MarkerService
    // constructor dependency; the echoed body's `marked` field carries the
    // service's marker iff the dependency was injected at resolve time. Reuses
    // the body-agnostic `echo` action — only the kernel's transform list differs.
    router.post("/echo/marked", EchoController.echo);
}
