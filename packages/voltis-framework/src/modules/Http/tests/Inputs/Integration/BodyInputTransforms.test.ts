import { testRequest } from "@voltis/modules/Testing/Internal/Http/TestRequestFactory";
import { describe, expect, test } from "bun:test";

import { HttpRequest } from "@voltis/modules/Http/HttpRequest";
import { ConvertEmptyStringsToNull } from "@voltis/modules/Http/Inputs/Transforms/ConvertEmptyStringsToNull";
import { StringLeafWalker } from "@voltis/modules/Utilities/StringLeafWalker/StringLeafWalker";
import { TrimStrings } from "@voltis/modules/Http/Inputs/Transforms/TrimStrings";
import type { InputTransformRunner } from "@voltis/modules/Http/Inputs/Transforms/InputTransform";
import { MalformedBodyException } from "@voltis/modules/Http/Exceptions/MalformedBodyException";
import { UnsafeInputKeyException } from "@voltis/modules/Http/Exceptions/UnsafeInputKeyException";

// ---------------------------------------------------------------------------
// Integration: how the request body applies an input-transform RUNNER at parse
// time, observed through the assembled HttpRequest → HttpRequestBody → BodyInputs
// surface.
//
// The runner is armed via the real public path — `request.applyInputTransforms(runner)`
// — exactly as the kernel arms it before a handler runs. We then read the body back
// through the public accessors (`request.json()`, `request.body.all()`,
// `request.formData()`) and pin where the runner is, and is NOT, applied.
//
// The architecture under test (verified against the implementation):
//   - The JSON parse path applies the runner ONCE inside `HttpRequestBody.parseJson`,
//     to the parsed object directly, before the result is memoised. Both
//     `request.json()` and the JSON body view (`buildJsonView`, which copies from that
//     same already-transformed object) therefore see the transformed value, and JSON is
//     never transformed twice.
//   - The FORM body view (`buildFormView`) reads the same runner back from the body
//     instance and applies it itself — the form path is the only place the runner runs
//     for form bodies. Native `request.formData()` deliberately does NOT consult it (a
//     `FormData` cannot hold `null`), so it returns raw strings unchanged.
//
// Boundary (out of scope here): the runner is supplied DIRECTLY. We never route through
// the kernel / registry / resolver that COMPOSES a runner from transform classes, and we
// never boot a server — those are owned by other test tiers. We also do not re-test
// StringLeafWalker internals or the pre-existing non-transform body parsing.
// ---------------------------------------------------------------------------

// Request builders mirror the existing BodyInputs unit suite exactly, so the wiring of
// `request.body` / `request.json()` / `request.formData()` is exercised the same way.

function jsonRequest(payload: unknown, contentType: string = "application/json"): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": contentType },
        body:    JSON.stringify(payload),
    }));
}

function rawJsonRequest(body: string, contentType: string = "application/json"): HttpRequest
{
    // A RAW JSON string (not a serialised JS object) is the only way to land a genuine
    // own `__proto__` data key on the parsed object — `{ "__proto__": X }` in source is
    // the prototype-setter syntax and never produces an own key. Used by the
    // prototype-key refusal test below.
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": contentType },
        body:    body,
    }));
}

function urlencodedRequest(body: string): HttpRequest
{
    return testRequest(new Request("https://voltis.test/items", {
        method:  "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body:    body,
    }));
}

function multipartRequest(formData: FormData): HttpRequest
{
    return testRequest(new Request("https://voltis.test/upload", {
        method: "POST",
        body:   formData,
    }));
}

// The anti-double-transform sentinel runner: a NON-IDEMPOTENT transform that appends "!" to every
// string leaf. Idempotent runners (e.g. trim) cannot distinguish one application from
// two — this one makes a double-apply visible in the value itself: "x" → "x!" once, but
// "x!!" if applied twice. Built on the framework's own StringLeafWalker so nested
// objects / arrays are covered and File parts are left untouched, exactly like the real
// built-in transforms.
const appendBangRunner: InputTransformRunner = (input: unknown): unknown =>
{
    return StringLeafWalker.walk(input, (leaf) => `${leaf}!`);
};

// A pure identity runner. Used to prove that arming a runner does not, by itself, alter
// values — only the runner's own logic does.
const identityRunner: InputTransformRunner = (input: unknown): unknown => input;

// A runner that THROWS. A transform failure is a programmer error, so it must propagate as
// the thrown error (a 500 through the kernel's exception pipeline), NOT be masked as a 400
// MalformedBodyException. The message is path-unique so the assertions pin THIS error,
// not any incidental parse failure.
const TRANSFORM_FAILURE_MESSAGE = "input transform blew up — programmer error, must propagate";

const throwingRunner: InputTransformRunner = (): unknown =>
{
    throw new Error(TRANSFORM_FAILURE_MESSAGE);
};

// A NON-MUTATING runner: returns a BRAND-NEW object and never touches the input. Unlike the
// mutating runners above (which reshape in place via StringLeafWalker), this is the only
// shape that proves the parse path memoises the runner's RETURN value, not the object it
// was handed. A regression to `runner(x); return x` would drop this output and echo the
// untouched input instead.
const replaceWithNewObjectRunner: InputTransformRunner = (): unknown =>
{
    return { replaced: true };
};

// Compose the two REAL built-in transforms into a single runner, in their canonical
// kernel order: TrimStrings first, then ConvertEmptyStringsToNull. This is the
// `(input) => convert.apply(trim.apply(input))` shape the kernel ultimately produces,
// exercised here without the kernel.
function buildBuiltinRunner(): InputTransformRunner
{
    const trim = new TrimStrings();
    const convert = new ConvertEmptyStringsToNull();

    return (input: unknown): unknown => convert.apply(trim.apply(input));
}

describe("BodyInputTransforms — input-transform runner applied at body parse time", () =>
{
    describe("JSON: the runner is applied exactly once across BOTH whole-body and field-view accessors", () =>
    {
        // The anti-double-transform guard. `request.json()` and `request.body.all()` read
        // from the same parsed object that the runner mutated once in
        // `HttpRequestBody.parseJson`. A non-idempotent sentinel ("x" → "x!") makes a
        // second application observable as "x!!" — so asserting EXACTLY "x!" on both
        // accessors pins single application end-to-end.

        test("request.json() reflects the runner exactly once — \"x\" becomes \"x!\", never \"x!!\"", async () =>
        {
            const request = jsonRequest({ name: "x" });
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<{ name: string }>();

            expect(parsed.name).toBe("x!");
        });

        test("request.body.all() reflects the runner exactly once — the JSON field view shares the single application", async () =>
        {
            const request = jsonRequest({ name: "x" });
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all.name).toBe("x!");
        });

        test("Regression (anti-double-transform): json() then body.all() on one request — both yield \"x!\", proving the runner runs ONCE not once-per-accessor", async () =>
        {
            // The anti-double-transform contract. If the JSON path applied the runner and the JSON
            // VIEW applied it again (the bug the design avoids), the field view would read
            // "x!!". Both surfaces are asserted on a single request so a per-accessor
            // double-apply cannot hide behind a fresh parse.
            const request = jsonRequest({ name: "x" });
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<{ name: string }>();
            const all = await request.body.all();

            expect(parsed.name).toBe("x!");
            expect(all.name).toBe("x!");
        });

        test("Regression (anti-double-transform): the inverse order — body.all() THEN json() — also yields exactly \"x!\"", async () =>
        {
            // Mirror of the previous case. Memoisation could warm in either order; a
            // one-way cache (the view warms but json() re-applies, or vice versa) would
            // pass one ordering and fail the other. Pinning both directions closes that.
            const request = jsonRequest({ name: "x" });
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();
            const parsed = await request.json<{ name: string }>();

            expect(all.name).toBe("x!");
            expect(parsed.name).toBe("x!");
        });

        test("the single application holds across MANY string leaves in one object — every leaf gets exactly one \"!\"", async () =>
        {
            const request = jsonRequest({ a: "1", b: "2", c: "3" });
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all).toEqual({ a: "1!", b: "2!", c: "3!" });
        });
    });

    describe("JSON: nested objects and arrays are transformed", () =>
    {
        // StringLeafWalker recurses plain objects and arrays, so the runner reaches every
        // string leaf however deeply nested. These pin that nested JSON is normalised
        // through the same single application, observed via the public accessors.

        test("a nested object's string leaves are transformed", async () =>
        {
            const request = jsonRequest({ user: { name: "ada", role: "admin" } });
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<{ user: { name: string; role: string } }>();

            expect(parsed.user).toEqual({ name: "ada!", role: "admin!" });
        });

        test("an array of strings is transformed element-by-element", async () =>
        {
            const request = jsonRequest({ tags: ["red", "green", "blue"] });
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all.tags).toEqual(["red!", "green!", "blue!"]);
        });

        test("deeply mixed objects-within-arrays-within-objects are transformed at every string leaf, exactly once", async () =>
        {
            const request = jsonRequest({
                items: [
                    { label: "a", meta: { note: "x" } },
                    { label: "b", meta: { note: "y" } },
                ],
            });
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<{
                items: { label: string; meta: { note: string } }[];
            }>();

            expect(parsed.items).toEqual([
                { label: "a!", meta: { note: "x!" } },
                { label: "b!", meta: { note: "y!" } },
            ]);
        });

        test("non-string leaves (numbers, booleans, null) are left untouched while sibling strings ARE transformed", async () =>
        {
            // The runner is string-only by construction. Pinning that arming it does not
            // disturb numbers / booleans / null — only string leaves change — so a
            // realistic mixed payload survives transform with its types intact.
            const request = jsonRequest({ name: "x", age: 25, active: true, deleted: null });
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all).toEqual({ name: "x!", age: 25, active: true, deleted: null });
        });
    });

    describe("Form (urlencoded): body.all() reflects the runner; native formData() does NOT", () =>
    {
        // The FormData-can't-hold-null asymmetry. `buildFormView` applies the runner to the
        // flattened record, so `request.body.all()` is transformed. `request.formData()`
        // returns the raw native FormData unchanged — raw strings, no transform — because a
        // FormData cannot represent the `null` the empty-string conversion would produce.

        test("request.body.all() on a urlencoded body reflects the runner", async () =>
        {
            const request = urlencodedRequest("name=x&city=y");
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all).toEqual({ name: "x!", city: "y!" });
        });

        test("request.formData() on a urlencoded body returns the NATIVE FormData unchanged — raw strings, runner NOT applied", async () =>
        {
            const request = urlencodedRequest("name=x&city=y");
            request.applyInputTransforms(appendBangRunner);

            const formData = await request.formData();

            // No trailing "!": the native form surface is deliberately untransformed.
            expect(formData.get("name")).toBe("x");
            expect(formData.get("city")).toBe("y");
        });

        test("both surfaces on ONE urlencoded request: body.all() is transformed, formData() is raw — pinning the asymmetry on a single request", async () =>
        {
            // The form-surface asymmetry. The same armed request exposes a transformed field
            // view and a raw native FormData simultaneously, so the divergence is a
            // genuine per-surface contract, not an artefact of two separate requests.
            const request = urlencodedRequest("name=x");
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();
            const formData = await request.formData();

            expect(all.name).toBe("x!");
            expect(formData.get("name")).toBe("x");
        });

        test("the form view application is single — repeated urlencoded keys collapse last-value-wins, then get exactly one \"!\"", async () =>
        {
            // Last-value-wins flattening happens before the runner, and the runner runs
            // once over the flattened record: "c" → "c!", never "c!!".
            const request = urlencodedRequest("tag=a&tag=b&tag=c");
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all.tag).toBe("c!");
        });
    });

    describe("Form (multipart): body.all() reflects the runner; native formData() does NOT; File parts are untouched", () =>
    {
        // The same asymmetry on the multipart path, plus the File-safety contract: the
        // runner (built on StringLeafWalker) returns non-plain objects untouched, so a
        // File part is never walked or replaced.

        test("request.body.all() on a multipart body reflects the runner for string parts", async () =>
        {
            const formData = new FormData();
            formData.set("name", "x");
            formData.set("city", "y");
            const request = multipartRequest(formData);
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all.name).toBe("x!");
            expect(all.city).toBe("y!");
        });

        test("request.formData() on a multipart body returns the native FormData unchanged — string parts stay raw", async () =>
        {
            const formData = new FormData();
            formData.set("name", "x");
            const request = multipartRequest(formData);
            request.applyInputTransforms(appendBangRunner);

            const native = await request.formData();

            expect(native.get("name")).toBe("x");
        });

        test("a multipart File part is left untouched by the runner — it appears as a File in body.all(), with its name and type intact", async () =>
        {
            // StringLeafWalker.isPlainObject returns false for a File, so the runner
            // returns it verbatim. Pinning that the transform never corrupts or replaces
            // a binary upload while it DOES transform a sibling string part.
            const formData = new FormData();
            formData.set("caption", "hello");
            formData.set("avatar", new File(["pixels"], "avatar.png", { type: "image/png" }));
            const request = multipartRequest(formData);
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            // Sibling string part IS transformed.
            expect(all.caption).toBe("hello!");

            // File part is the same kind of value, untouched.
            const avatar = all.avatar;
            expect(avatar).toBeInstanceOf(File);
            if (avatar instanceof File)
            {
                expect(avatar.name).toBe("avatar.png");
                expect(avatar.type).toBe("image/png");
                expect(await avatar.text()).toBe("pixels");
            }
        });

        test("request.formData() exposes the File part unchanged too — the native multipart surface carries the raw File", async () =>
        {
            const formData = new FormData();
            formData.set("avatar", new File(["pixels"], "avatar.png", { type: "image/png" }));
            const request = multipartRequest(formData);
            request.applyInputTransforms(appendBangRunner);

            const native = await request.formData();

            const avatar = native.get("avatar");
            expect(avatar).toBeInstanceOf(File);
            if (avatar instanceof File)
            {
                expect(avatar.name).toBe("avatar.png");
            }
        });
    });

    describe("No runner armed → identity (today's default behaviour)", () =>
    {
        // The unarmed default. A request constructed directly in a test (as the framework
        // does NOT arm a runner) must leave the parsed body exactly as the client sent it
        // — no transform, on any accessor. This is the regression floor that guarantees
        // the feature is strictly opt-in.

        test("JSON: request.json() is unchanged when no runner is armed", async () =>
        {
            const request = jsonRequest({ name: "  spaced  ", empty: "" });

            const parsed = await request.json<{ name: string; empty: string }>();

            expect(parsed).toEqual({ name: "  spaced  ", empty: "" });
        });

        test("JSON: request.body.all() is unchanged when no runner is armed", async () =>
        {
            const request = jsonRequest({ name: "  spaced  ", empty: "" });

            const all = await request.body.all();

            expect(all).toEqual({ name: "  spaced  ", empty: "" });
        });

        test("Form (urlencoded): request.body.all() is unchanged when no runner is armed", async () =>
        {
            const request = urlencodedRequest("name=%20%20spaced%20%20");

            const all = await request.body.all();

            expect(all).toEqual({ name: "  spaced  " });
        });

        test("an EXPLICITLY identity runner is observably indistinguishable from no runner — values pass through untouched", async () =>
        {
            // Arming a runner is not, on its own, what changes values: only the runner's
            // logic does. An identity runner armed on the public path leaves the body
            // exactly as sent, on both the whole-body and field-view accessors.
            const request = jsonRequest({ name: "  spaced  " });
            request.applyInputTransforms(identityRunner);

            const parsed = await request.json<{ name: string }>();
            const all = await request.body.all();

            expect(parsed.name).toBe("  spaced  ");
            expect(all.name).toBe("  spaced  ");
        });
    });

    describe("Composed built-in transforms: TrimStrings then ConvertEmptyStringsToNull", () =>
    {
        // The realistic end-to-end case: the two REAL built-in transforms composed into a
        // single runner in their canonical kernel order — `convert.apply(trim.apply(input))`
        // — and armed via the public path. Order matters: trim collapses "   " to "", then
        // convert turns "" into null. The two run as one runner, so JSON is transformed once.

        test("a whitespace-only JSON field becomes null (trim → \"\" → convert → null)", async () =>
        {
            // The order-dependent case. ConvertEmptyStringsToNull alone leaves "   " intact
            // (it only converts the exact empty string); trimming first is what makes the
            // whitespace-only field collapse to null.
            const request = jsonRequest({ note: "   " });
            request.applyInputTransforms(buildBuiltinRunner());

            const parsed = await request.json<{ note: string | null }>();

            expect(parsed.note).toBeNull();
        });

        test("a padded JSON field is trimmed to its inner content (\"  a  \" → \"a\")", async () =>
        {
            const request = jsonRequest({ note: "  a  " });
            request.applyInputTransforms(buildBuiltinRunner());

            const parsed = await request.json<{ note: string }>();

            expect(parsed.note).toBe("a");
        });

        test("the already-empty string \"\" becomes null directly", async () =>
        {
            // Trim leaves "" as "", convert turns it into null — the no-whitespace branch
            // of the same composition.
            const request = jsonRequest({ note: "" });
            request.applyInputTransforms(buildBuiltinRunner());

            const all = await request.body.all();

            expect(all.note).toBeNull();
        });

        test("a realistic mixed payload: padded, whitespace-only, empty, and substantive fields each normalise correctly in one pass", async () =>
        {
            const request = jsonRequest({
                name:     "  Ada  ",
                nickname: "   ",
                bio:      "",
                age:      42,
            });
            request.applyInputTransforms(buildBuiltinRunner());

            const parsed = await request.json<{
                name: string;
                nickname: string | null;
                bio: string | null;
                age: number;
            }>();

            expect(parsed).toEqual({
                name:     "Ada",
                nickname: null,
                bio:      null,
                age:      42,
            });
        });

        test("the composed runner reaches nested string leaves too (trim + empty-to-null inside a nested object)", async () =>
        {
            const request = jsonRequest({ profile: { name: "  Ada  ", title: "   " } });
            request.applyInputTransforms(buildBuiltinRunner());

            const parsed = await request.json<{ profile: { name: string; title: string | null } }>();

            expect(parsed.profile).toEqual({ name: "Ada", title: null });
        });

        test("the composed built-in runner, like the sentinel, is applied exactly once across json() and body.all()", async () =>
        {
            // Single-application also holds for the real composition — a second pass over
            // an already-trimmed "Ada" would be a no-op (trim is idempotent), but a second
            // empty-to-null pass over an already-null value would throw if it walked it as
            // a string; pinning equality on both accessors confirms one coherent pass.
            const request = jsonRequest({ name: "  Ada  ", empty: "  " });
            request.applyInputTransforms(buildBuiltinRunner());

            const parsed = await request.json<{ name: string; empty: string | null }>();
            const all = await request.body.all();

            expect(parsed).toEqual({ name: "Ada", empty: null });
            expect(all).toEqual({ name: "Ada", empty: null });
        });

        test("Form (urlencoded): the composed runner normalises the field view, while native formData() keeps the raw padded/empty strings", async () =>
        {
            // The form asymmetry under the real transforms: body.all() sees null for the
            // whitespace-only field; formData() still holds the raw "   " because a
            // FormData cannot carry null. This is precisely why native formData() does not
            // consult the runner.
            const request = urlencodedRequest("name=%20%20Ada%20%20&blank=%20%20%20");
            request.applyInputTransforms(buildBuiltinRunner());

            const all = await request.body.all();
            const formData = await request.formData();

            expect(all).toEqual({ name: "Ada", blank: null });
            expect(formData.get("name")).toBe("  Ada  ");
            expect(formData.get("blank")).toBe("   ");
        });
    });

    describe("Edge cases — the runner over body shapes that are not key-addressable", () =>
    {
        // BodyInputs collapses non-object JSON roots (arrays, scalars, null) to an empty
        // view regardless of the runner, while `request.json()` remains the faithful
        // whole-document accessor — and IS transformed. These pin that the runner and the
        // view's shape policy compose without surprises.

        test("a JSON array ROOT is transformed in request.json(), but request.body.all() is still the empty view", async () =>
        {
            // The view collapses array roots (not key-addressable); the whole-body
            // accessor returns the transformed array. Both behaviours coexist on one
            // armed request.
            const request = jsonRequest(["a", "b"]);
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<string[]>();
            const all = await request.body.all();

            expect(parsed).toEqual(["a!", "b!"]);
            expect(all).toEqual({});
        });

        test("a JSON scalar string ROOT is transformed in request.json(); body.all() stays the empty view", async () =>
        {
            const request = jsonRequest("hello");
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<string>();
            const all = await request.body.all();

            expect(parsed).toBe("hello!");
            expect(all).toEqual({});
        });

        test("a JSON null ROOT survives the runner as null (the walker returns non-string, non-container values untouched)", async () =>
        {
            const request = jsonRequest(null);
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<null>();
            const all = await request.body.all();

            expect(parsed).toBeNull();
            expect(all).toEqual({});
        });

        test("an empty JSON object {} survives the runner as {} — no leaves to transform", async () =>
        {
            const request = jsonRequest({});
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all).toEqual({});
        });

        test("a body-less GET request resolves body.all() to the empty view even with a runner armed — the runner is never invoked with no body to parse", async () =>
        {
            // The runner is armed but there is no body: BodyInputs short-circuits on
            // `!hasBody` before any parse or transform, so the empty view is returned and
            // the runner is never reached. Arming a runner must never make a body-less
            // request behave differently.
            const request = testRequest(new Request("https://voltis.test/items", {
                method: "GET",
            }));
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all).toEqual({});
            expect(await request.body.get("anything")).toBeNull();
        });
    });

    describe("Runner over hazardous string leaves — the transform sees exactly what the client sent", () =>
    {
        // Type-domain hazards for the string leaves the runner operates on. The runner must
        // receive the genuine code units of the decoded body and return them faithfully —
        // no truncation mid-emoji, no normalisation drift, no surprises around empty or
        // control-character leaves.

        test("a multi-byte UTF-8 leaf (accent + CJK + astral emoji) is handed to the runner intact and round-trips with the appended marker", async () =>
        {
            // café 世界 🌍 spans 2-, 3-, and 4-byte UTF-8 sequences. The runner appends to
            // the whole decoded string; pinning the exact result proves the leaf reached
            // the runner uncorrupted (no U+FFFD, no split surrogate).
            const request = jsonRequest({ msg: "café 世界 🌍" });
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<{ msg: string }>();

            expect(parsed.msg).toBe("café 世界 🌍!");
        });

        test("an empty-string leaf is a real leaf — the runner is invoked on it and \"\" becomes \"!\"", async () =>
        {
            // "" is a string leaf, so StringLeafWalker calls the transform on it: the
            // sentinel produces "!". This is the raw single-append behaviour BEFORE any
            // empty-to-null policy (which the composed built-in suite covers separately).
            const request = jsonRequest({ blank: "" });
            request.applyInputTransforms(appendBangRunner);

            const all = await request.body.all();

            expect(all.blank).toBe("!");
        });

        test("a control-character leaf (NUL) is preserved through the runner — byte-pinned, not silently dropped", async () =>
        {
            // \x00 is written as an escape so the test file stays plain-text. The runner
            // must not strip or mangle control characters; the marker is appended after
            // the NUL and the leaf length is pinned to guard against silent truncation.
            const request = jsonRequest({ token: "a\x00b" });
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.json<{ token: string }>();

            expect(parsed.token).toBe("a\x00b!");
            expect(parsed.token.length).toBe(4);
            expect(parsed.token.charCodeAt(1)).toBe(0);
        });

        test("a JSON \"__proto__\" own key is refused before the runner runs, so the transform never sees it", async () =>
        {
            // The prototype-key guard runs on what JSON.parse built, ahead of the
            // runner: a transform that copied keys by assignment would otherwise be
            // handed an own "__proto__" key it could turn into a prototype change.
            // (A raw JSON string is the only way to land a genuine own __proto__ key.)
            let runnerCalls = 0;

            const countingRunner: InputTransformRunner = (value) =>
            {
                runnerCalls += 1;
                return value;
            };

            const request = rawJsonRequest("{\"__proto__\":\"x\",\"safe\":\"y\"}");
            request.applyInputTransforms(countingRunner);

            const refusal = await request.json().catch((error: unknown) => error);

            expect(refusal).toBeInstanceOf(UnsafeInputKeyException);
            expect(runnerCalls).toBe(0);
            // The canary: an unrelated fresh object must not have inherited anything.
            expect(({} as Record<string, unknown>)["safe"]).toBeUndefined();
        });
    });

    describe("Body parse cache and the runner — one parse, one transform, regardless of accessor count", () =>
    {
        // HttpRequestBody memoises its JSON promise and BodyInputs memoises its view; the
        // runner runs inside the JSON parse, so neither memo can cause a re-transform. Many
        // mixed accessor calls on one request must all observe the same single application.

        test("a flurry of mixed accessor calls (json, body.get, body.has, body.all) all observe the single application without stream-consumed errors", async () =>
        {
            const request = jsonRequest({ email: "a@b.c", name: "x" });
            request.applyInputTransforms(appendBangRunner);

            const json = await request.json<{ email: string; name: string }>();
            const email = await request.body.get("email");
            const hasName = await request.body.has("name");
            const all = await request.body.all();

            expect(json).toEqual({ email: "a@b.c!", name: "x!" });
            expect(email).toBe("a@b.c!");
            expect(hasName).toBe(true);
            expect(all).toEqual({ email: "a@b.c!", name: "x!" });
        });

        test("request.body.get(field) returns the transformed value (the field view shares the JSON path's single application)", async () =>
        {
            const request = jsonRequest({ name: "x" });
            request.applyInputTransforms(appendBangRunner);

            const value = await request.body.get("name");

            expect(value).toBe("x!");
        });
    });

    describe("a throwing transform propagates as-is — never masked as a 400 MalformedBodyException", () =>
    {
        // Load-bearing contract: the runner is applied OUTSIDE the JSON-parse try/catch in
        // `HttpRequestBody.parseJson` (and outside any 400-producing path in `buildFormView`).
        // A transform failure is a programmer error, so it must surface as the thrown error —
        // a 500 at the kernel — NOT be wrapped as a 400. Were the runner moved INSIDE the
        // parse try/catch, transform bugs would silently become MalformedBodyException 400s
        // and this suite would stay green; these tests fail loudly if that regression lands.

        test("request.json() rejects with the transform's own error, not a 400 MalformedBodyException", async () =>
        {
            // The body is VALID JSON, so the ONLY possible error source is the runner.
            const request = jsonRequest({ name: "ok" });
            request.applyInputTransforms(throwingRunner);

            const rejection = await request.json().then(() => null, (error: unknown) => error);

            expect(rejection).toBeInstanceOf(Error);
            expect((rejection as Error).message).toContain(TRANSFORM_FAILURE_MESSAGE);
            // The contract being pinned: a transform failure is NOT a malformed-body (400).
            expect(rejection).not.toBeInstanceOf(MalformedBodyException);
        });

        test("request.body.all() on a JSON body propagates the same error, not a 400", async () =>
        {
            const request = jsonRequest({ name: "ok" });
            request.applyInputTransforms(throwingRunner);

            const rejection = await request.body.all().then(() => null, (error: unknown) => error);

            expect(rejection).toBeInstanceOf(Error);
            expect((rejection as Error).message).toContain(TRANSFORM_FAILURE_MESSAGE);
            expect(rejection).not.toBeInstanceOf(MalformedBodyException);
        });

        test("the urlencoded form path propagates a throwing runner too — buildFormView does not mask it as a 400", async () =>
        {
            // The form view applies the runner itself; a throw there must propagate exactly
            // like the JSON path, not become a MalformedBodyException.
            const request = urlencodedRequest("name=ok&note=value");
            request.applyInputTransforms(throwingRunner);

            const rejection = await request.body.all().then(() => null, (error: unknown) => error);

            expect(rejection).toBeInstanceOf(Error);
            expect((rejection as Error).message).toContain(TRANSFORM_FAILURE_MESSAGE);
            expect(rejection).not.toBeInstanceOf(MalformedBodyException);
        });
    });

    describe("the runner's RETURN value is what is used — a non-mutating transform's new object survives", () =>
    {
        // The contract `parseJson` and `buildFormView` rely on: each uses the runner's
        // RETURN value, not the object it was handed. A NON-MUTATING transform (returns a
        // brand-new object, never touches the input) is the only shape that distinguishes
        // `return runner(x)` from a maintainer's "tidy" to `runner(x); return x` — every
        // other runner in this suite mutates in place via StringLeafWalker, which masks the
        // difference. These guard exactly the regression that would otherwise ship green.

        test("JSON: request.json() reflects the runner's new object, not the original parsed body", async () =>
        {
            const request = jsonRequest({ original: "value" });
            request.applyInputTransforms(replaceWithNewObjectRunner);

            const parsed = await request.json();

            // parseJson returns the runner's return value, so the replacement object — not
            // the input `parsed` — is memoised. A regression to `runner(parsed); return
            // parsed` would echo { original: "value" } and fail here.
            expect(parsed).toEqual({ replaced: true });
        });

        test("JSON: request.body.all() inherits the same returned object — the field view reads parseJson's result", async () =>
        {
            const request = jsonRequest({ original: "value" });
            request.applyInputTransforms(replaceWithNewObjectRunner);

            const all = await request.body.all();

            expect(all).toEqual({ replaced: true });
        });

        test("Form: request.body.all() reflects the runner's new object — buildFormView uses the runner's return, not the view it built", async () =>
        {
            const request = urlencodedRequest("original=value");
            request.applyInputTransforms(replaceWithNewObjectRunner);

            const all = await request.body.all();

            expect(all).toEqual({ replaced: true });
        });
    });

    describe("transforms touch only the input view — the raw accessors are untransformed, and the parsed views are deep-frozen", () =>
    {
        // Completes the "where transforms apply" contract and pins the freeze boundary: the
        // runner runs only on the JSON and form parse paths, while the parsed read-models
        // (request.body.*, request.json(), request.xml()) are all deep-frozen. The raw
        // accessors (text / bytes / formData) stay untransformed and mutable.

        test("request.json() and request.body.all() are both deep-frozen read-models", async () =>
        {
            const request = jsonRequest({ name: "x" });
            request.applyInputTransforms(identityRunner);

            const json = await request.json<Record<string, unknown>>();
            const all = await request.body.all();

            // The JSON parse path applies the runner in place, THEN deep-freezes the result
            // before memoising, so json() and the shared field view are both immutable — a
            // mutation to one can never corrupt what a later read of the other observes.
            expect(Object.isFrozen(json)).toBe(true);
            expect(Object.isFrozen(all)).toBe(true);
        });

        test("request.text() is not transformed — it returns the raw body unchanged with a runner armed", async () =>
        {
            const request = jsonRequest({ name: "ada" });
            request.applyInputTransforms(appendBangRunner);

            const text = await request.text();

            // The runner runs only on the JSON/form paths; text() returns the raw body string,
            // so the "!" the runner would append to a string leaf never appears.
            expect(text).toBe('{"name":"ada"}');
        });

        test("request.xml() is not transformed — the runner never runs on the XML parse path", async () =>
        {
            const request = testRequest(new Request("https://voltis.test/items", {
                method:  "POST",
                headers: { "Content-Type": "application/xml" },
                body:    "<root><name>ada</name></root>",
            }));
            request.applyInputTransforms(appendBangRunner);

            const parsed = await request.xml();

            // If XML were transformed, the string leaf "ada" would become "ada!".
            const serialised = JSON.stringify(parsed);
            expect(serialised).toContain("ada");
            expect(serialised).not.toContain("ada!");
        });
    });
});
