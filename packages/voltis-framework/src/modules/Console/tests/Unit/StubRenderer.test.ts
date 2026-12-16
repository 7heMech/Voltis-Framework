import { describe, expect, test } from "bun:test";

import { StubRenderingError } from "#voltis/modules/Console/Errors/StubRenderingError";
import { StubRenderer } from "#voltis/modules/Console/Generators/StubRenderer";
import { commandStub } from "#voltis/modules/Console/Generators/Stubs/commandStub";
import { controllerStub } from "#voltis/modules/Console/Generators/Stubs/controllerStub";
import { middlewareStub } from "#voltis/modules/Console/Generators/Stubs/middlewareStub";
import { requestStub } from "#voltis/modules/Console/Generators/Stubs/requestStub";

function renderExpectingStubRenderingError(
    template: string,
    tokens: Readonly<Record<string, string>>
): StubRenderingError
{
    try
    {
        new StubRenderer().render(template, tokens);
    }
    catch (error)
    {
        expect(error).toBeInstanceOf(StubRenderingError);

        return error as StubRenderingError;
    }

    throw new Error("Expected render() to throw StubRenderingError, but it returned normally.");
}

describe("StubRenderer", () => {
    describe("token replacement", () => {
        test("replaces a single {{ token }} with its mapped value", () => {
            const rendered = new StubRenderer().render(
                "export class {{ className }} {}",
                { className: "SendEmailsCommand" }
            );

            expect(rendered).toBe("export class SendEmailsCommand {}");
        });

        test("replaces every occurrence of a repeated token, not just the first", () => {
            // The controller stub repeats {{ className }} four times —
            // definition class, message, const export, bindController call.
            const rendered = new StubRenderer().render(controllerStub, { className: "LinkController" });

            expect(rendered).toContain("export class LinkControllerDefinition extends Controller");
            expect(rendered).toContain("message: 'LinkController ready.'");
            expect(rendered).toContain("export const LinkController = bindController(LinkControllerDefinition);");
            expect(rendered).not.toContain("{{");
            expect(rendered).not.toContain("}}");
        });

        test("matches placeholders regardless of interior whitespace — {{className}}, {{ className }}, {{  className  }}", () => {
            const rendered = new StubRenderer().render(
                "{{className}}|{{ className }}|{{  className  }}",
                { className: "Widget" }
            );

            expect(rendered).toBe("Widget|Widget|Widget");
        });

        test("renders every stub template's tokens without leaving a placeholder behind", () => {
            const renderer = new StubRenderer();

            const renderedCommand = renderer.render(commandStub, {
                className: "SendEmailsCommand",
                commandName: "billing:send-emails",
            });
            const renderedController = renderer.render(controllerStub, { className: "LinkController" });
            const renderedMiddleware = renderer.render(middlewareStub, { className: "AuditMiddleware" });
            const renderedRequest = renderer.render(requestStub, { className: "CreateUserRequest" });

            for (const rendered of [renderedCommand, renderedController, renderedMiddleware, renderedRequest])
            {
                expect(rendered).not.toContain("{{");
            }

            expect(renderedCommand).toContain("defineSignature('billing:send-emails')");
            expect(renderedMiddleware).toContain("export class AuditMiddleware extends Middleware");
            expect(renderedRequest).toContain("export class CreateUserRequest extends RequestValidation");
        });

        test("an empty template renders to an empty string", () => {
            expect(new StubRenderer().render("", { className: "X" })).toBe("");
        });

        test("an empty-string token value is a valid entry — only an absent entry counts as missing", () => {
            const rendered = new StubRenderer().render("[{{ suffix }}]", { suffix: "" });

            expect(rendered).toBe("[]");
        });

        test("unused entries in the token map are simply ignored", () => {
            const rendered = new StubRenderer().render("{{ className }}", {
                className: "Thing",
                commandName: "never-used",
            });

            expect(rendered).toBe("Thing");
        });
    });

    describe("literal replacement — token values are never treated as replacement patterns", () => {
        test("dollar substitution sequences ($&, $', $`, $1, $$) in a token value land verbatim", () => {
            // String.prototype.replace gives $-sequences meaning in
            // string replacements; the renderer must insert values literally.
            const rendered = new StubRenderer().render("value={{ v }}", { v: "$& $' $` $1 $$ $<name>" });

            expect(rendered).toBe("value=$& $' $` $1 $$ $<name>");
        });

        test("backslashes and regex metacharacters in a token value land verbatim", () => {
            const rendered = new StubRenderer().render("path={{ p }}", { p: "C:\\Users\\.*+?[]{}()^" });

            expect(rendered).toBe("path=C:\\Users\\.*+?[]{}()^");
        });

        test("astral characters in a token value round-trip without corruption", () => {
            // "🙂" is a surrogate pair — two UTF-16 code units that must
            // survive the replace untouched.
            const rendered = new StubRenderer().render("say {{ word }}", { word: "🙂 done" });

            expect(rendered).toBe("say 🙂 done");
            expect(rendered.codePointAt(4)).toBe(0x1F642);
        });

        test("a token value containing a {{ placeholder }} shape is not re-expanded", () => {
            // Replacement is single-pass: values are output, never re-scanned.
            const rendered = new StubRenderer().render("{{ outer }}", { outer: "{{ inner }}" });

            expect(rendered).toBe("{{ inner }}");
        });
    });

    describe("missing tokens fail loud with StubRenderingError", () => {
        test("a template token with no map entry throws naming that token", () => {
            const error = renderExpectingStubRenderingError("hello {{ missing }}", {});

            expect(error.code).toBe("stub-rendering-failed");
            expect(error.message).toContain("missing values for: missing");
        });

        test("every distinct missing token is listed, each exactly once despite repeats", () => {
            const error = renderExpectingStubRenderingError(
                "{{ missing }} {{ missing }} {{ alsoMissing }}",
                {}
            );

            expect(error.message).toContain("missing values for: missing, alsoMissing");
        });

        test("a mix of known and unknown tokens still throws — no partially-rendered stub is returned", () => {
            const error = renderExpectingStubRenderingError(
                "{{ className }} needs {{ commandName }}",
                { className: "SendEmailsCommand" }
            );

            expect(error.message).toContain("missing values for: commandName");
            expect(error.message).not.toContain("className");
        });

        test("inherited Object.prototype keys are not token values — {{ constructor }} and {{ __proto__ }} count as missing", () => {
            // Regression: a plain-object token map inherits `constructor`,
            // `toString`, `__proto__`, ... — an unchecked indexed read
            // rendered those into the stub ("[object Object]", function
            // source) instead of failing loud. Only own entries count.
            for (const inheritedKey of ["constructor", "__proto__", "toString", "hasOwnProperty"])
            {
                const error = renderExpectingStubRenderingError(
                    `broken {{ ${inheritedKey} }}`,
                    { className: "X" }
                );

                expect(error.message).toContain(`missing values for: ${inheritedKey}`);
            }
        });
    });

    describe("what is not a token", () => {
        test("braces around a non-word sequence are left verbatim and do not throw — the grammar is \\w+ only", () => {
            const rendered = new StubRenderer().render(
                "{{ kebab-name }} and {{ two words }} and {{}}",
                {}
            );

            expect(rendered).toBe("{{ kebab-name }} and {{ two words }} and {{}}");
        });

        test("single braces are plain text", () => {
            const rendered = new StubRenderer().render("{ className }", { className: "X" });

            expect(rendered).toBe("{ className }");
        });
    });

    describe("template-literal escaping in the command stub", () => {
        test("the command stub's escaped \\${...} sequences render as literal ${...} in the output", () => {
            // Regression: the stub is authored inside a TypeScript template
            // literal, so its own interpolation must be escaped as \${...}
            // at the source level — an unescaped sequence would be evaluated
            // when the stub constant is built instead of landing verbatim
            // in the generated file.
            const rendered = new StubRenderer().render(commandStub, {
                className: "SendEmailsCommand",
                commandName: "send-emails",
            });

            expect(rendered).toContain("`Running send-emails for '${input.argument('name')}'...`");
            expect(rendered).not.toContain("\\${");
        });
    });
});
