import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";

/**
 * Drift guard over the environment a new app starts with. The template
 * writes most settings in more than one place: a default in
 * `env.schema.ts`, a value in `.env.example`, which a new app copies to
 * `.env`, a fallback in `config/app.ts`, and the app's own address in
 * `config/cors.ts`. A value changed in one place and not the others
 * gives a new app two answers, such as a server on one port whose
 * allowed origin names another.
 *
 * So every variable with a value in `.env.example` and a default in the
 * schema holds the same value in both, but for the differences listed in
 * `DELIBERATE_DIFFERENCES`, each with its reason; every fallback in
 * `config/app.ts` is the schema's default; and the allowed origin is the
 * origin of the app's default address, which names the default port.
 */

type SchemaDefault = string | number | boolean;

const repositoryRoot = new URL("../../../../../../../", import.meta.url);

const TEMPLATE_PATH = "packages/create-voltis/template";

/**
 * The variables whose value in `.env.example` differs from the schema's
 * default on purpose, each with the reason.
 */
const DELIBERATE_DIFFERENCES: Readonly<Record<string, string>> = {
    APP_DEBUG: "the example file turns debug output on for development, and a server with no value for it keeps it off",
};

function readTemplateFile(templateRelativePath: string): string
{
    return readFileSync(fileURLToPath(new URL(`${TEMPLATE_PATH}/${templateRelativePath}`, repositoryRoot)), "utf-8");
}

function parseTypeScript(fileName: string, source: string): ts.SourceFile
{
    return ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

/** Every call expression in a source file, in the order it is written. */
function callsIn(sourceFile: ts.SourceFile): readonly ts.CallExpression[]
{
    const calls: ts.CallExpression[] = [];

    const collectCalls = (node: ts.Node): void =>
    {
        if (ts.isCallExpression(node))
        {
            calls.push(node);
        }

        ts.forEachChild(node, collectCalls);
    };

    collectCalls(sourceFile);

    return calls;
}

/** The text of a property's key, or `null` for a key that is computed. */
function keyTextOf(property: ts.ObjectLiteralElementLike): string | null
{
    const key = property.name;

    if (key !== undefined && (ts.isIdentifier(key) || ts.isStringLiteral(key)))
    {
        return key.text;
    }

    return null;
}

/** A literal's value: a string, a number or a boolean, and throws for anything else. */
function literalValueOf(expression: ts.Expression, describedAs: string): SchemaDefault
{
    if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression))
    {
        return expression.text;
    }

    if (ts.isNumericLiteral(expression))
    {
        return Number(expression.text);
    }

    if (expression.kind === ts.SyntaxKind.TrueKeyword)
    {
        return true;
    }

    if (expression.kind === ts.SyntaxKind.FalseKeyword)
    {
        return false;
    }

    throw new Error(`${describedAs} is not written as a string, a number or a boolean, so it cannot be compared.`);
}

/** The default each variable of the template's `env.schema.ts` declares, by the variable's name. */
function schemaDefaults(): ReadonlyMap<string, SchemaDefault>
{
    const schemaCall = callsIn(parseTypeScript("env.schema.ts", readTemplateFile("env.schema.ts")))
        .find((call) => ts.isIdentifier(call.expression) && call.expression.text === "defineEnvSchema");
    const declarations = schemaCall?.arguments[0];

    if (declarations === undefined || ts.isObjectLiteralExpression(declarations) === false)
    {
        throw new Error("The template's env.schema.ts does not pass an object written out to defineEnvSchema().");
    }

    const defaults = new Map<string, SchemaDefault>();

    for (const variable of declarations.properties)
    {
        const variableName = keyTextOf(variable);

        if (variableName === null || ts.isPropertyAssignment(variable) === false || ts.isObjectLiteralExpression(variable.initializer) === false)
        {
            throw new Error("Every variable in the template's env.schema.ts must be declared under a written name, as an object written out.");
        }

        const declaredDefault = variable.initializer.properties.find((setting) => keyTextOf(setting) === "default");

        if (declaredDefault !== undefined && ts.isPropertyAssignment(declaredDefault))
        {
            defaults.set(variableName, literalValueOf(declaredDefault.initializer, `The default of ${variableName}`));
        }
    }

    return defaults;
}

/** The value each line of the template's `.env.example` sets, by the variable's name, with any quotes around it removed. */
function exampleFileValues(): ReadonlyMap<string, string>
{
    const values = new Map<string, string>();

    for (const line of readTemplateFile(".env.example").split("\n"))
    {
        const trimmedLine = line.trim();
        const equalsIndex = trimmedLine.indexOf("=");

        if (trimmedLine === "" || trimmedLine.startsWith("#") || equalsIndex === -1)
        {
            continue;
        }

        const writtenValue = trimmedLine.slice(equalsIndex + 1);
        const isQuoted = writtenValue.length >= 2 && (writtenValue.startsWith("\"") || writtenValue.startsWith("'")) && writtenValue.endsWith(writtenValue[0] ?? "");

        values.set(trimmedLine.slice(0, equalsIndex), isQuoted ? writtenValue.slice(1, -1) : writtenValue);
    }

    return values;
}

/** Each `env(name, fallback)` call in the template's `config/app.ts`, as the variable's name and its fallback. */
function appConfigFallbacks(): ReadonlyMap<string, SchemaDefault>
{
    const fallbacks = new Map<string, SchemaDefault>();

    for (const call of callsIn(parseTypeScript("app.ts", readTemplateFile("config/app.ts"))))
    {
        const [nameArgument, fallbackArgument] = call.arguments;

        if (ts.isIdentifier(call.expression) === false || call.expression.text !== "env" || nameArgument === undefined || fallbackArgument === undefined)
        {
            continue;
        }

        if (ts.isStringLiteral(nameArgument) === false)
        {
            throw new Error("The template's config/app.ts calls env() with a variable's name that is not written as a string.");
        }

        fallbacks.set(nameArgument.text, literalValueOf(fallbackArgument, `The fallback config/app.ts gives ${nameArgument.text}`));
    }

    return fallbacks;
}

/** The origins the template's `config/cors.ts` allows, as written. */
function allowedOrigins(): readonly string[]
{
    const sourceFile = parseTypeScript("cors.ts", readTemplateFile("config/cors.ts"));
    const originLists: (readonly string[])[] = [];

    const collectOriginLists = (node: ts.Node): void =>
    {
        if (ts.isPropertyAssignment(node) && keyTextOf(node) === "origins" && ts.isArrayLiteralExpression(node.initializer))
        {
            originLists.push(node.initializer.elements.map((element) => String(literalValueOf(element, "An origin in config/cors.ts"))));
        }

        ts.forEachChild(node, collectOriginLists);
    };

    collectOriginLists(sourceFile);

    const [onlyOriginList] = originLists;

    if (onlyOriginList === undefined || originLists.length > 1)
    {
        throw new Error(`The template's config/cors.ts must write its origins as one array, and it writes ${originLists.length}.`);
    }

    return onlyOriginList;
}

/** The port an address names, or the one its scheme implies when it names none. */
function portOf(address: URL): string
{
    if (address.port !== "")
    {
        return address.port;
    }

    return address.protocol === "https:" ? "443" : "80";
}

/** The default the schema declares for a variable, and throws when it declares none. */
function schemaDefaultOf(defaults: ReadonlyMap<string, SchemaDefault>, variableName: string): SchemaDefault
{
    const declaredDefault = defaults.get(variableName);

    if (declaredDefault === undefined)
    {
        throw new Error(`The template's env.schema.ts declares no default for ${variableName}.`);
    }

    return declaredDefault;
}

describe("the template's environment defaults", () =>
{
    const defaults = schemaDefaults();
    const exampleValues = exampleFileValues();

    test("every variable with a value in .env.example and a default in env.schema.ts holds the same value in both, but for the deliberate differences", () =>
    {
        const comparedNames = [...exampleValues.keys()].filter((variableName) => defaults.has(variableName) && Object.hasOwn(DELIBERATE_DIFFERENCES, variableName) === false);
        const disagreements = comparedNames
            .filter((variableName) => exampleValues.get(variableName) !== String(defaults.get(variableName)))
            .map((variableName) => `${variableName}: .env.example has '${exampleValues.get(variableName)}', the schema's default is '${String(defaults.get(variableName))}'`);

        expect(disagreements).toEqual([]);
        // The values a new app's address and language come from are among those compared.
        expect(comparedNames).toEqual(expect.arrayContaining(["APP_HOSTNAME", "APP_PORT", "APP_URL", "APP_LOCALE"]));
    });

    test.each(Object.keys(DELIBERATE_DIFFERENCES))("%s, a deliberate difference, has a value in .env.example and a default in env.schema.ts that differ", (variableName) =>
    {
        // A listed variable whose two values came to agree, or that lost one of them, no longer needs its entry.
        expect(exampleValues.has(variableName)).toBe(true);
        expect(exampleValues.get(variableName)).not.toBe(String(schemaDefaultOf(defaults, variableName)));
    });

    test("every fallback in config/app.ts is the default env.schema.ts declares for the same variable", () =>
    {
        const fallbacks = appConfigFallbacks();
        const disagreements = [...fallbacks]
            .filter(([variableName, fallback]) => defaults.get(variableName) !== fallback)
            .map(([variableName, fallback]) => `${variableName}: config/app.ts falls back to '${String(fallback)}', the schema's default is '${String(defaults.get(variableName))}'`);

        expect(disagreements).toEqual([]);
        expect([...fallbacks.keys()]).toEqual(expect.arrayContaining(["APP_HOSTNAME", "APP_PORT", "APP_URL"]));
    });

    test("APP_URL's default names the port APP_PORT's default listens on", () =>
    {
        const defaultAddress = new URL(String(schemaDefaultOf(defaults, "APP_URL")));

        expect(portOf(defaultAddress)).toBe(String(schemaDefaultOf(defaults, "APP_PORT")));
    });

    test("config/cors.ts allows the origin of APP_URL's default, and no other", () =>
    {
        expect(allowedOrigins()).toEqual([new URL(String(schemaDefaultOf(defaults, "APP_URL"))).origin]);
    });
});
