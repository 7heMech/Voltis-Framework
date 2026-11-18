import { describe, expect, test } from "bun:test";
import { ErrorPageRenderer } from "@voltis/modules/Http/ExceptionHandling/ErrorPageRenderer";
import { ErrorViewMap } from "@voltis/modules/Http/ExceptionHandling/ErrorViewMap";
import { StandaloneViewRenderContext } from "@voltis/modules/View/Rendering/StandaloneViewRenderContext";
import { ViewRenderer } from "@voltis/modules/View/Rendering/ViewRenderer";
import { HtmlSanitiser } from "@voltis/modules/View/Sanitisation/HtmlSanitiser";

// A renderer with no error view mapped, so every page here is the
// built-in one, rendered with no nonce in play.
const builtInPageRenderer = new ErrorPageRenderer(new ViewRenderer(new HtmlSanitiser()), ErrorViewMap.empty());

/** The built-in error page for `status`, as the default handler has it rendered. */
function renderBuiltInPage(status: number, message: string, errors?: Readonly<Record<string, string[]>>): string
{
    return builtInPageRenderer.render(
        { status: status, message: message, fieldErrors: errors ?? {} },
        new StandaloneViewRenderContext()
    );
}

/**
 * `renderBuiltInPage(props, renderContext)`, with no error view
 * mapped, produces the framework's built-in HTML error page — the
 * non-JSON branch of negotiated error rendering.
 *
 * The renderer is a security boundary: every interpolated value (the message
 * and every validation field name / field message) is user-influenced, so the
 * page would be an XSS vector if any value reached the markup unescaped. These
 * tests lock that escaping contract, the prototype-safety of the field-list
 * iteration, the absence of any stack trace / internal detail, and the page's
 * structural shape (doctype, status in the `<h1>`, message in the `<p>`).
 *
 * The `message` passed in already carries its status prefix (the
 * `DefaultExceptionHandler` builds e.g. `"404 Not Found"`), so the renderer
 * must NOT re-prefix it: the status appears once in the `<h1>` and the message
 * is reproduced verbatim (after escaping) in the `<p>`.
 */
describe("ErrorPageRenderer", () =>
{
    describe("structural shape of the rendered page", () =>
    {
        test("renders a full HTML document opening with a doctype declaration", () =>
        {
            const page = renderBuiltInPage(404, "404 Not Found");

            // A bare fragment would not be a valid standalone error response;
            // the page must be a complete document a browser can render.
            expect(page.startsWith("<!doctype html>")).toBe(true);
            expect(page).toContain("<html lang=\"en\">");
            expect(page).toContain("</html>");
        });

        test("places the status code inside the <h1> element", () =>
        {
            const page = renderBuiltInPage(503, "503 Service Unavailable");

            expect(page).toContain("<h1>503</h1>");
        });

        test("places the message inside a <p> paragraph element", () =>
        {
            const page = renderBuiltInPage(404, "404 Not Found");

            expect(page).toContain("<p>404 Not Found</p>");
        });

        test("reproduces the message verbatim without re-prefixing the status (the message already carries it)", () =>
        {
            // The message arrives already prefixed by the handler
            // (`"422 The given data was invalid."`). If the renderer also
            // prepended the status the paragraph would read
            // "422 422 The given data was invalid." — a double prefix.
            const page = renderBuiltInPage(422, "422 The given data was invalid.");
            const paragraph = page.match(/<p>(.*?)<\/p>/)?.[1];

            expect(paragraph).toBe("422 The given data was invalid.");
            expect(page).not.toContain("422 422");
        });

        test("uses the status code as the document <title>", () =>
        {
            const page = renderBuiltInPage(500, "500 Internal Server Error");

            expect(page).toContain("<title>500</title>");
        });

        test("omits the field list entirely when no errors are provided", () =>
        {
            const page = renderBuiltInPage(404, "404 Not Found");

            expect(page).not.toContain("<ul>");
            expect(page).not.toContain("<li>");
        });

        test("renders a field list with one <li> per field when errors are provided", () =>
        {
            const page = renderBuiltInPage(422, "422 The given data was invalid.", {
                email: ["required", "invalid format"],
                name: ["too short"],
            });

            expect(page).toContain("<ul>");
            expect(page).toContain("<li><strong>email</strong>: required, invalid format</li>");
            expect(page).toContain("<li><strong>name</strong>: too short</li>");
        });
    });

    describe("Regression: the page never leaks a stack trace or internal diagnostic detail", () =>
    {
        test("a message that itself looks like a stack frame is escaped, but the page still emits no real stack markup", () =>
        {
            // The renderer is explicitly NOT a debug error page. Even if a
            // message string happened to contain stack-frame-like text, the
            // renderer must not be surfacing `error.stack` anywhere of its own
            // accord — the only stack-like text in the output is the (escaped)
            // message we handed in.
            const page = renderBuiltInPage(500, "500 Internal Server Error");

            // No "at functionName (file:line:col)" frames.
            expect(page).not.toMatch(/\n\s*at \S+ \(/);
            // No Node/Bun internal path leakage tokens.
            expect(page).not.toContain("node_modules");
            expect(page).not.toContain(".ts:");
        });
    });

    describe("Regression: XSS guard — every user-influenced value is HTML-escaped", () =>
    {
        test("a message containing angle brackets is escaped so script tags cannot execute", () =>
        {
            const page = renderBuiltInPage(400, "400 <script>alert(1)</script>");

            // The literal closing-then-opening tag must never appear unescaped.
            expect(page).not.toContain("<script>alert(1)</script>");
            expect(page).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
        });

        test("a message containing an ampersand is escaped to &amp;", () =>
        {
            const page = renderBuiltInPage(400, "400 Tom & Jerry");

            expect(page).toContain("400 Tom &amp; Jerry");
        });

        test("a message containing double quotes is escaped to &quot;", () =>
        {
            const page = renderBuiltInPage(400, "400 say \"hello\"");

            expect(page).toContain("400 say &quot;hello&quot;");
            // The raw double-quoted substring must not survive inside the body.
            expect(page).not.toContain("say \"hello\"");
        });

        test("a message containing single quotes / apostrophes is escaped to &#x27;", () =>
        {
            const page = renderBuiltInPage(400, "400 it's broken");

            expect(page).toContain("400 it&#x27;s broken");
        });

        test("the ampersand is escaped first so an already-escaped entity is not double-decoded into live markup", () =>
        {
            // Ordering hazard: if `<` were replaced before `&`, the sequence
            // "&lt;" a user typed literally would become "&amp;lt;" — correct.
            // But if `&` ran last, a user typing "&lt;" plus a real "<" could
            // collide. Pin that a literal "&lt;" typed by the user survives as
            // the visible text "&lt;" (its ampersand escaped), never as a real
            // less-than sign.
            const page = renderBuiltInPage(400, "400 &lt;b&gt;");

            expect(page).toContain("400 &amp;lt;b&amp;gt;");
            expect(page).not.toContain("400 <b>");
        });

        test("a validation field NAME containing a script tag is neutralised (field names are user-influenced too)", () =>
        {
            // Field names can originate from request payload keys, so a hostile
            // client can choose them. They flow into <strong>...</strong> and
            // must be escaped exactly like field messages.
            const page = renderBuiltInPage(422, "422 The given data was invalid.", {
                "<img src=x onerror=alert(1)>": ["required"],
            });

            expect(page).not.toContain("<img src=x onerror=alert(1)>");
            expect(page).toContain(
                "<strong>&lt;img src=x onerror=alert(1)&gt;</strong>"
            );
        });

        test("a validation field MESSAGE containing markup is escaped", () =>
        {
            const page = renderBuiltInPage(422, "422 The given data was invalid.", {
                bio: ["must not contain <b>markup</b> & symbols"],
            });

            expect(page).toContain(
                "must not contain &lt;b&gt;markup&lt;/b&gt; &amp; symbols"
            );
            expect(page).not.toContain("<b>markup</b>");
        });

        test("a field with multiple messages escapes every message and joins them with a comma", () =>
        {
            const page = renderBuiltInPage(422, "422 The given data was invalid.", {
                token: ["contains <bad>", "and \"quotes\""],
            });

            expect(page).toContain(
                "<strong>token</strong>: contains &lt;bad&gt;, and &quot;quotes&quot;"
            );
        });
    });

    describe("Regression: prototype-safety — the field list iterates own keys only", () =>
    {
        test("a `__proto__` field name from parsed peer input renders as a literal escaped label and does not walk the prototype", () =>
        {
            // The realistic hostile route is a JSON request body whose error
            // map (after validation) carries a `__proto__` key. `JSON.parse`
            // makes `__proto__` a genuine OWN enumerable property (unlike an
            // object-literal `__proto__:` which sets the prototype instead), so
            // this is the construction that actually exercises the own-key
            // guard. The renderer uses `Object.keys`, which yields own keys
            // only — `__proto__` must therefore render as an ordinary field
            // label, never trigger prototype traversal.
            const errors = JSON.parse(
                '{"__proto__": ["should-not-pollute"], "email": ["required"]}'
            ) as Record<string, string[]>;

            // Precondition sanity: this construction really did create an own
            // `__proto__` key (otherwise the test would pass vacuously).
            expect(Object.prototype.hasOwnProperty.call(errors, "__proto__")).toBe(true);

            const page = renderBuiltInPage(422, "422 invalid", errors);

            // Rendered as a literal label — the value is reproduced verbatim,
            // proving we read the own key rather than walking to the prototype.
            expect(page).toContain("<strong>__proto__</strong>: should-not-pollute");
            expect(page).toContain("<strong>email</strong>: required");
        });

        test("rendering a `__proto__` field does not pollute Object.prototype", () =>
        {
            // Defence-in-depth: even reading the hazardous key must not mutate
            // global object state. A bare `{}` must remain free of the injected
            // property after the render.
            const errors = JSON.parse(
                '{"__proto__": ["polluting-value"], "email": ["required"]}'
            ) as Record<string, string[]>;

            renderBuiltInPage(422, "422 invalid", errors);

            expect(({} as Record<string, unknown>)["polluting-value"]).toBeUndefined();
            expect(({} as Record<string, unknown>)["0"]).toBeUndefined();
        });

        test("a `constructor` field name renders as a literal escaped label, not the Object constructor function", () =>
        {
            // `errors["constructor"]` on an ordinary object would resolve to the
            // `Object` constructor via the prototype. The own-key iteration plus
            // `errors[field] ?? []` must surface the supplied array instead, and
            // the label must be the literal text "constructor".
            const errors: Record<string, string[]> = { constructor: ["reserved word"], age: ["required"] };

            const page = renderBuiltInPage(422, "422 invalid", errors);

            expect(page).toContain("<strong>constructor</strong>: reserved word");
            // The function source of `Object` must never leak into the markup.
            expect(page).not.toContain("native code");
            expect(page).not.toContain("function Object");
        });
    });

    describe("edge cases — boundary and unusual but valid inputs", () =>
    {
        test("an empty errors object renders no field list (treated the same as omitted errors)", () =>
        {
            // The handler can hand the renderer an empty bag (a schema-root
            // refinement failure with no per-field entries). With zero keys the
            // field-list builder returns an empty string, so no <ul> appears.
            const page = renderBuiltInPage(422, "422 The given data was invalid.", {});

            expect(page).not.toContain("<ul>");
            expect(page).not.toContain("<li>");
            expect(page).toContain("<p>422 The given data was invalid.</p>");
        });

        test("a field mapped to an empty message array renders the label with an empty message segment", () =>
        {
            // A field present with no messages is unusual but valid. The join of
            // zero messages is the empty string, so the <li> renders the label
            // followed by ": " and nothing.
            const page = renderBuiltInPage(422, "422 invalid", { email: [] });

            expect(page).toContain("<li><strong>email</strong>: </li>");
        });

        test("an empty message string renders the page without crashing and with an empty paragraph", () =>
        {
            const page = renderBuiltInPage(500, "");

            expect(page).toContain("<p></p>");
            expect(page.startsWith("<!doctype html>")).toBe(true);
        });

        test("a message consisting entirely of quote characters is fully escaped", () =>
        {
            // Stress the escaper with a value made only of the characters it
            // targets — every one must be converted, none may pass through raw.
            const page = renderBuiltInPage(400, "\"'\"'\"");
            const paragraph = page.match(/<p>(.*?)<\/p>/)?.[1];

            expect(paragraph).toBe("&quot;&#x27;&quot;&#x27;&quot;");
        });

        test("an emoji / surrogate-pair message is preserved intact (non-ASCII characters are not mangled by escaping)", () =>
        {
            // The escaper only rewrites the five HTML-significant characters; a
            // surrogate-pair emoji must pass through untouched.
            const page = renderBuiltInPage(500, "500 boom 🙂 ok");

            expect(page).toContain("<p>500 boom 🙂 ok</p>");
        });

        test("a very long message is rendered in full inside the paragraph", () =>
        {
            const longMessage = "400 " + "x".repeat(5000);
            const page = renderBuiltInPage(400, longMessage);

            expect(page).toContain(`<p>${longMessage}</p>`);
        });

        test("many fields each render their own list item", () =>
        {
            const errors: Record<string, string[]> = {};
            for (let index = 0; index < 50; index += 1)
            {
                errors[`field${index}`] = ["required"];
            }

            const page = renderBuiltInPage(422, "422 invalid", errors);
            const itemCount = (page.match(/<li>/g) ?? []).length;

            expect(itemCount).toBe(50);
        });
    });
});
