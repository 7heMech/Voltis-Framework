import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import chalk from "chalk";

import { StylePalette } from "#voltis/modules/Console/Io/StylePalette";

/**
 * StylePalette contract: an explicitly-levelled chalk wrapper. Level 0
 * (ANSI disabled) must be a pure identity over the input; an enabled
 * palette must emit real SGR escape sequences and never rewrite the
 * text it wraps. Crucially the level is *explicit* — chalk's own
 * environment sniffing (NO_COLOR, ambient TTY detection) must have no
 * say once the palette is constructed.
 */
const ANSI_ESCAPE = "\u001b";

function stripAnsi(text: string): string
{
    return text.replace(/\u001b\[[0-9;]*m/g, "");
}

type StyleMethodExpectation = {
    readonly methodName: string;
    readonly applyStyle: (palette: StylePalette, text: string) => string;
    /** SGR open sequences this method must emit when ANSI is enabled. */
    readonly openCodes: readonly string[];
};

const styleMethodExpectations: readonly StyleMethodExpectation[] = [
    { methodName: "info", applyStyle: (palette, text) => palette.info(text), openCodes: [`${ANSI_ESCAPE}[34m`] },
    { methodName: "success", applyStyle: (palette, text) => palette.success(text), openCodes: [`${ANSI_ESCAPE}[32m`] },
    { methodName: "warn", applyStyle: (palette, text) => palette.warn(text), openCodes: [`${ANSI_ESCAPE}[33m`] },
    { methodName: "error", applyStyle: (palette, text) => palette.error(text), openCodes: [`${ANSI_ESCAPE}[31m`, `${ANSI_ESCAPE}[1m`] },
    { methodName: "alert", applyStyle: (palette, text) => palette.alert(text), openCodes: [`${ANSI_ESCAPE}[41m`, `${ANSI_ESCAPE}[37m`] },
    { methodName: "comment", applyStyle: (palette, text) => palette.comment(text), openCodes: [`${ANSI_ESCAPE}[90m`] },
    { methodName: "question", applyStyle: (palette, text) => palette.question(text), openCodes: [`${ANSI_ESCAPE}[36m`] },
    { methodName: "commandText", applyStyle: (palette, text) => palette.commandText(text), openCodes: [`${ANSI_ESCAPE}[36m`, `${ANSI_ESCAPE}[1m`] },
    { methodName: "commandName", applyStyle: (palette, text) => palette.commandName(text), openCodes: [`${ANSI_ESCAPE}[32m`] },
    { methodName: "heading", applyStyle: (palette, text) => palette.heading(text), openCodes: [`${ANSI_ESCAPE}[33m`] },
    { methodName: "brand", applyStyle: (palette, text) => palette.brand(text), openCodes: [`${ANSI_ESCAPE}[35m`] },
    { methodName: "muted", applyStyle: (palette, text) => palette.muted(text), openCodes: [`${ANSI_ESCAPE}[90m`] },
    { methodName: "bold", applyStyle: (palette, text) => palette.bold(text), openCodes: [`${ANSI_ESCAPE}[1m`] },
];

describe("StylePalette", () => {
    describe("ANSI disabled — every style method is a pure identity", () => {
        const plainPalette = new StylePalette(false);

        for (const expectation of styleMethodExpectations)
        {
            test(`${expectation.methodName}() returns the input string unchanged, with no escape sequences`, () => {
                const styled = expectation.applyStyle(plainPalette, "Deploy complete");

                expect(styled).toBe("Deploy complete");
                expect(styled).not.toContain(ANSI_ESCAPE);
            });
        }

        test("successGlyph() is empty so plain output carries no decorative glyph", () => {
            expect(plainPalette.successGlyph()).toBe("");
            expect(plainPalette.failureGlyph()).toBe("");
            expect(plainPalette.warningGlyph()).toBe("");
        });
    });

    describe("ANSI enabled — each style method emits its own SGR codes and never rewrites the text", () => {
        const colourPalette = new StylePalette(true);

        for (const expectation of styleMethodExpectations)
        {
            test(`${expectation.methodName}() wraps the text in its expected escape codes`, () => {
                const styled = expectation.applyStyle(colourPalette, "Deploy complete");

                for (const openCode of expectation.openCodes)
                {
                    expect(styled).toContain(openCode);
                }

                // Styling wraps — stripping the codes must give back the
                // exact input, proving no characters were altered.
                expect(stripAnsi(styled)).toBe("Deploy complete");
            });
        }

        test("successGlyph() is the tick glyph followed by a space", () => {
            expect(colourPalette.successGlyph()).toBe("✔ ");
            expect(colourPalette.failureGlyph()).toBe("✗ ");
            expect(colourPalette.warningGlyph()).toBe("⚠ ");
        });
    });

    describe("NO_COLOR must not affect the palette — the explicit level is the whole contract", () => {
        let originalNoColour: string | undefined;

        beforeEach(() => {
            originalNoColour = process.env.NO_COLOR;
        });

        afterEach(() => {
            if (originalNoColour === undefined)
            {
                delete process.env.NO_COLOR;
            }
            else
            {
                process.env.NO_COLOR = originalNoColour;
            }
        });

        test("an ANSI-enabled palette still emits escape codes when NO_COLOR is set in the environment", () => {
            process.env.NO_COLOR = "1";

            const palette = new StylePalette(true);

            expect(palette.info("still styled")).toContain(`${ANSI_ESCAPE}[34m`);
        });

        test("an ANSI-disabled palette stays plain when NO_COLOR is set — level 0 already owns that outcome", () => {
            process.env.NO_COLOR = "1";

            const palette = new StylePalette(false);

            expect(palette.info("still plain")).toBe("still plain");
        });
    });

    describe("ambient chalk level — clamped so a forced palette always produces escapes", () => {
        let originalChalkLevel: typeof chalk.level;

        beforeEach(() => {
            originalChalkLevel = chalk.level;
        });

        afterEach(() => {
            chalk.level = originalChalkLevel;
        });

        test("an ANSI-enabled palette emits escape codes even when the ambient chalk level is 0 (non-TTY runner)", () => {
            chalk.level = 0;

            const palette = new StylePalette(true);

            expect(palette.info("clamped up")).toContain(`${ANSI_ESCAPE}[34m`);
        });

        test("a rich ambient level (3) still produces the basic named-colour codes for palette methods", () => {
            chalk.level = 3;

            const palette = new StylePalette(true);
            const styled = palette.brand("rich terminal");

            expect(styled).toContain(`${ANSI_ESCAPE}[35m`);
            expect(stripAnsi(styled)).toBe("rich terminal");
        });
    });

    describe("adversarial input — styling must never corrupt the wrapped text", () => {
        const colourPalette = new StylePalette(true);

        test("emoji (surrogate pairs) survive styling byte-for-byte", () => {
            const message = "\u{1F680} launch ready \u{1F30D}";

            // A rocket emoji is two UTF-16 code units — exact-equality
            // after stripping guards against any mid-surrogate mangling.
            expect("\u{1F680}".length).toBe(2);
            expect(stripAnsi(colourPalette.success(message))).toBe(message);
        });

        test("combining marks are not silently normalised to their precomposed form", () => {
            const decomposed = "cafe\u0301";

            const recovered = stripAnsi(colourPalette.comment(decomposed));

            expect(recovered).toBe(decomposed);
            expect(recovered.length).toBe(5);
            expect(recovered.charCodeAt(4)).toBe(0x0301);
        });

        test("an empty string styles to nothing visible", () => {
            expect(stripAnsi(colourPalette.error(""))).toBe("");
        });

        test("very long input passes through styling without truncation", () => {
            const longMessage = "x".repeat(10_000);

            expect(stripAnsi(colourPalette.heading(longMessage))).toBe(longMessage);
        });
    });

    describe("isNoColorRequested — the NO_COLOR convention probe", () => {
        let originalNoColour: string | undefined;

        beforeEach(() => {
            originalNoColour = process.env.NO_COLOR;
        });

        afterEach(() => {
            if (originalNoColour === undefined)
            {
                delete process.env.NO_COLOR;
            }
            else
            {
                process.env.NO_COLOR = originalNoColour;
            }
        });

        test("any non-empty value requests no colour — the convention says the value itself is irrelevant", () => {
            process.env.NO_COLOR = "1";
            expect(StylePalette.isNoColorRequested()).toBe(true);

            process.env.NO_COLOR = "false";
            expect(StylePalette.isNoColorRequested()).toBe(true);
        });

        test("an empty string does not request it — the convention requires a non-empty value", () => {
            process.env.NO_COLOR = "";

            expect(StylePalette.isNoColorRequested()).toBe(false);
        });

        test("an unset variable does not request it", () => {
            delete process.env.NO_COLOR;

            expect(StylePalette.isNoColorRequested()).toBe(false);
        });
    });

    describe("identity", () => {
        test("the static displayName survives minification as the class's readable name", () => {
            expect(StylePalette.displayName).toBe("StylePalette");
        });
    });
});
