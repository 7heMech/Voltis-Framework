import { describe, expect, test } from "bun:test";
import { ConvertEmptyStringsToNull } from "#voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";
import { HttpKernelDefinition } from "#voltis/modules/Http/HttpKernelDefinition";
import { TrimStrings } from "#voltis/modules/Http/Inputs/Transforms/TrimStrings";
import type { ApplicationKernels } from "#voltis/modules/System/main";
import { FeatureApp } from "../Support/FeatureApp";
import { FeatureTestHarness } from "../Support/FeatureTestHarness";
import { PrefixMarkedField } from "../fixtures/input-transforms/modules/Echo/Interface/InputTransforms/PrefixMarkedField";

/**
 * Black-box coverage of the assembled input-transform pipeline, driven over a
 * real loopback socket. The `input-transforms` fixture boots the full framework
 * and its `Echo` module echoes `request.body.all()` straight back as JSON, so
 * whatever the pipeline did to the parsed view is directly visible in the
 * response.
 *
 * The single load-bearing fact this tier owns: the transform list DECLARED on
 * the HTTP kernel's `inputTransforms` field actually reaches the parsed body on
 * a real boot, in declaration order, on both the JSON and form parse paths — and
 * a route's `.withoutInputTransform(...)` opt-out is honoured over a real
 * request. The leaf logic (trim, empty→null, nested recursion, prototype safety)
 * and the routing-metadata mechanics are owned by their own unit/integration
 * suites and are deliberately NOT re-run here.
 *
 * The kernel is supplied the same way as every other custom-kernel feature test
 * (`ApplicationKernels.feature.test.ts`): a `HttpKernelDefinition` subclass that
 * declares the field, handed to `FeatureApp.serve` via the `kernels.http` slot.
 */
describe("Input transforms over the wire (feature)", () =>
{
    FeatureTestHarness.installIsolation();

    // The canonical production wiring: trim first, then convert empty strings to
    // null. Order matters — a whitespace-only field must collapse to "" under
    // TrimStrings before ConvertEmptyStringsToNull can null it, which the
    // padded-then-empty cases below exercise.
    class InputTransformsHttpKernel extends HttpKernelDefinition
    {
        protected override readonly inputTransforms = [TrimStrings, ConvertEmptyStringsToNull];
    }

    function kernelsWithInputTransforms(): ApplicationKernels
    {
        return { http: new InputTransformsHttpKernel() };
    }

    describe("the declared kernel transform list reaches a JSON body", () =>
    {
        test("POST /echo with a padded field and an empty field — the echoed body is trimmed then empty→nulled, in declaration order", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: kernelsWithInputTransforms() });

            const response = await app.fetch("/echo", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: "  alice  ", note: "" }),
            });

            expect(response.status).toBe(200);
            // `name` proves TrimStrings ran; `note` proves ConvertEmptyStringsToNull
            // ran. Both being correct in one body proves the declared list reached
            // the parsed view at all — the whole point of this tier.
            expect(await response.json()).toEqual({ name: "alice", note: null });
        });

        test("POST /echo with a whitespace-only field — trim collapses it to \"\" and empty→null then nulls it, proving declaration ORDER not just presence", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: kernelsWithInputTransforms() });

            // A whitespace-only value is the case that pins ORDER: only because
            // TrimStrings runs BEFORE ConvertEmptyStringsToNull does "   " become
            // null. Were the order reversed, "   " would survive (empty→null sees
            // a non-empty string), then trim would leave "". So `null` here is
            // unique to the correct order — `""` would mean the list ran reversed.
            const response = await app.fetch("/echo", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ blank: "   " }),
            });

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ blank: null });
        });

        test("POST /echo with a nested JSON object and array — transforms recurse into the whole structure, not just top-level keys", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: kernelsWithInputTransforms() });

            // Nested object + array, so the response proves the composed runner
            // walks the whole parsed structure over the wire — a top-level-only
            // application would leave the inner values untouched.
            const response = await app.fetch("/echo", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    profile: { displayName: "  bob  ", bio: "" },
                    tags: ["  red  ", ""],
                }),
            });

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({
                profile: { displayName: "bob", bio: null },
                tags: ["red", null],
            });
        });
    });

    describe("the declared kernel transform list reaches a form-encoded body", () =>
    {
        test("POST /echo as application/x-www-form-urlencoded — a padded field is trimmed and an empty field is nulled in request.body.all()", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: kernelsWithInputTransforms() });

            // The form parse path applies the same composed runner as JSON, but
            // through BodyInputs.buildFormView() rather than HttpRequestBody.json().
            // Driving a real urlencoded body proves the declared list reaches THAT
            // path too — body.all() must reflect the trimmed + nulled values.
            const formBody = new URLSearchParams({ name: "  carol  ", note: "" });

            const response = await app.fetch("/echo", {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: formBody.toString(),
            });

            expect(response.status).toBe(200);
            // Default route → full stack: the padded `name` is trimmed and the
            // empty `note` is nulled, exactly as on the JSON path.
            expect(await response.json()).toEqual({ name: "carol", note: null });
        });
    });

    describe("a route's .withoutInputTransform(...) opt-out is honoured over the wire", () =>
    {
        test("POST /echo/keep-empty — the route excludes ConvertEmptyStringsToNull, so an empty field stays \"\" while trim still applies", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: kernelsWithInputTransforms() });

            // Same payload as the full-pipeline JSON case above, but this route declares
            // `.withoutInputTransform(ConvertEmptyStringsToNull)`. The exclusion is
            // pinned by `note` staying "" (NOT null) — that is the unique signal
            // the opt-out reached the parsed body. `name` still being trimmed
            // proves the exclusion is surgical: only the named transform is
            // dropped, TrimStrings still runs. Asserting BOTH is what makes the
            // case pin "ConvertEmptyStringsToNull was excluded" rather than "all
            // transforms were skipped".
            const response = await app.fetch("/echo/keep-empty", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ name: "  alice  ", note: "" }),
            });

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ name: "alice", note: "" });
        });

        test("the SAME empty field is nulled on /echo but kept on /echo/keep-empty — the divergence is the opt-out, isolating it from the global default", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: kernelsWithInputTransforms() });

            const payload = JSON.stringify({ note: "" });
            const requestInit: RequestInit = {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: payload,
            };

            // Both routes share the same fixture, kernel, and payload — the ONLY
            // difference is that /echo/keep-empty carries the exclusion. Asserting
            // the two responses diverge on exactly the excluded behaviour proves
            // the opt-out is what causes the difference, not some unrelated route
            // config: the global default still nulls, the opt-out route does not.
            const defaultResponse = await app.fetch("/echo", requestInit);
            const optOutResponse = await app.fetch("/echo/keep-empty", requestInit);

            expect(await defaultResponse.json()).toEqual({ note: null });
            expect(await optOutResponse.json()).toEqual({ note: "" });
        });
    });

    describe("a userland transform's constructor dependency is injected by the container", () =>
    {
        // The constructor-injection case. PrefixMarkedField (in the AST-scanned fixture module)
        // declares a REQUIRED MarkerService constructor parameter. Listing it on a
        // kernel and booting proves the whole DI path end to end: the transform is
        // resolved through the container via the dependency-map path (like a
        // controller, NOT a framework singleton), its dependency is satisfied, and
        // the injected service's effect reaches the parsed body over a real socket.
        class MarkerInjectionHttpKernel extends HttpKernelDefinition
        {
            // A DI'd transform (constructor takes a service) is assignable to the
            // kernel's `inputTransforms` field — the field types each entry as
            // `InputTransformReference`, the container-constructible class shape.
            // This declaration would not compile if the reference type still
            // required a no-arg constructor, so the suite compiling is itself the
            // type-level proof.
            protected override readonly inputTransforms = [PrefixMarkedField];
        }

        function kernelsWithMarkerInjection(): ApplicationKernels
        {
            return { http: new MarkerInjectionHttpKernel() };
        }

        test("POST /echo/marked — the echoed `marked` field carries the injected service's marker, proving the dependency was constructor-injected", async () =>
        {
            const app = await FeatureApp.serve("input-transforms", { kernels: kernelsWithMarkerInjection() });

            // PrefixMarkedField prepends MarkerService.marker() to the `marked`
            // field. The marker appearing is the unique signal the service reached
            // the transform: the container can only construct PrefixMarkedField by
            // first resolving and injecting MarkerService, so a correctly-prefixed
            // value is direct evidence the injection happened. Were DI not wired,
            // the transform's resolution would fail at request time rather than echo
            // an unprefixed value — so
            // a 200 with the prefix is the affirmative proof, not a coincidence.
            const response = await app.fetch("/echo/marked", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ marked: "hello" }),
            });

            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ marked: "marked-by-service:hello" });
        });
    });
});
