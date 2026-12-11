import { describe, expect, test } from "bun:test";

import { html } from "#voltis/modules/View/Helpers/html";
import { Template } from "#voltis/modules/View/Template";

/**
 * The `html` tag makes a template, holding the template's text and its
 * values apart, and builds no string: escaping is the renderer's work,
 * done by where each value sits once the text has been compiled.
 */
describe("html", () =>
{
    test("it makes a template holding the text JavaScript gave it and the values as they were given", () =>
    {
        const value = { a: 1 };
        const template = html`<p>${ value }</p><i>${ "<x>" }</i>`;

        expect(Template.isTemplate(template)).toBe(true);
        expect([...template.strings]).toEqual(["<p>", "</p><i>", "</i>"]);
        expect(template.values[0]).toBe(value);
        expect(template.values[1]).toBe("<x>");
    });

    test("the same place in the code gives the same text each time, which is what the renderer's cache keys on", () =>
    {
        const templates = ["a", "b"].map((name) => html`<b>${ name }</b>`);

        expect(templates[0]?.strings).toBe(templates[1]?.strings);
        expect(templates[0]?.values).not.toEqual(templates[1]?.values);
    });

    test("isTemplate() refuses a plain object shaped like a template", () =>
    {
        expect(Template.isTemplate({ strings: ["<p>"], values: [] })).toBe(false);
        expect(Template.isTemplate(null)).toBe(false);
    });
});
