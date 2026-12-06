import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { FrameworkEvent } from "@voltis/modules/Events/FrameworkEvent";

/**
 * Every class in the Auth module's `Events/` folder, found by reading
 * the folder, so an event added later is covered with no row to add
 * here. An auth event reaches every listener an application registers,
 * and a listener may log or store all it holds, so an event holds only
 * what the code that dispatches it hands its constructor. A field the
 * event's class adds by itself, such as a password, a hash, a link's
 * token or a code, would reach every listener though the dispatching
 * code never handed it over.
 *
 * Each event is built with a stand-in value for each parameter its
 * constructor declares in its source, and these cases pin that its own
 * fields are the two stamps every event carries, then those parameters,
 * each holding the value it was given, and nothing besides.
 */

/** A class of the folder, as the cases build it: with one value per parameter its constructor declares. */
type EventConstructor = new (...constructorValues: unknown[]) => FrameworkEvent;

/** The fields the Events module's base gives every event, before its own. */
const STAMPS_EVERY_EVENT_CARRIES: readonly string[] = ["eventId", "occurredAt"];

const EVENTS_FOLDER = new URL("../../Events/", import.meta.url);

/** The names of the folder's files, each without its `.ts`. */
const EVENT_FILE_NAMES: readonly string[] = readdirSync(fileURLToPath(EVENTS_FOLDER))
    .filter((fileName) => fileName.endsWith(".ts"))
    .map((fileName) => fileName.slice(0, -".ts".length));

/** Each file's name beside what it exports under that name. */
const EVENT_EXPORTS: readonly (readonly [fileName: string, exported: unknown])[] = await Promise.all(
    EVENT_FILE_NAMES.map(async (fileName) =>
    {
        const eventModule = await import(new URL(`${fileName}.ts`, EVENTS_FOLDER).href) as Readonly<Record<string, unknown>>;

        return [fileName, eventModule[fileName]] as const;
    })
);

function isEventClass(exported: unknown): exported is EventConstructor
{
    return typeof exported === "function" && exported.prototype instanceof FrameworkEvent;
}

/** `exported` as an event class; fails naming the file when it is not one. */
function requireEventClass(fileName: string, exported: unknown): EventConstructor
{
    if (isEventClass(exported) === false)
    {
        throw new Error(`Auth/Events/${fileName}.ts does not export a FrameworkEvent class named ${fileName}.`);
    }

    return exported;
}

/**
 * The names of the parameters the constructor of the class `fileName`
 * declares, in order, read from its source: none for a class with no
 * constructor of its own. Fails naming the file when the file declares
 * no class of that name.
 */
function constructorParameterNamesOf(fileName: string): readonly string[]
{
    const sourcePath = fileURLToPath(new URL(`${fileName}.ts`, EVENTS_FOLDER));
    const sourceFile = ts.createSourceFile(sourcePath, readFileSync(sourcePath, "utf-8"), ts.ScriptTarget.Latest, true);
    const eventClass = sourceFile.statements
        .filter(ts.isClassDeclaration)
        .find((classDeclaration) => classDeclaration.name?.text === fileName);

    if (eventClass === undefined)
    {
        throw new Error(`Auth/Events/${fileName}.ts declares no class named ${fileName}.`);
    }

    const eventConstructor = eventClass.members.find(ts.isConstructorDeclaration);

    return eventConstructor === undefined ? [] : eventConstructor.parameters.map((parameter) => parameter.name.getText(sourceFile));
}

describe("the Auth module's events — what each carries", () =>
{
    test("every file of Auth/Events/ is an event that exports the FrameworkEvent class it is named after, and the folder holds at least one", () =>
    {
        expect(EVENT_FILE_NAMES.length).toBeGreaterThan(0);
        expect(EVENT_FILE_NAMES.filter((fileName) => fileName.endsWith("Event") === false)).toEqual([]);
        expect(EVENT_EXPORTS.filter(([, exported]) => isEventClass(exported) === false).map(([fileName]) => fileName)).toEqual([]);
    });

    test.each(EVENT_EXPORTS)("%s carries the two stamps every event has, then exactly the parameters its constructor declares, each holding the value it was given, and nothing besides", (fileName, exported) =>
    {
        const EventClass = requireEventClass(fileName, exported);
        const parameterNames = constructorParameterNamesOf(fileName);
        const givenValues = parameterNames.map((parameterName) => `the value given as ${parameterName}`);
        const event = new EventClass(...givenValues);

        expect(Object.keys(event)).toEqual([...STAMPS_EVERY_EVENT_CARRIES, ...parameterNames]);
        expect(Reflect.ownKeys(event)).toEqual([...STAMPS_EVERY_EVENT_CARRIES, ...parameterNames]);
        expect(parameterNames.map((parameterName) => Reflect.get(event, parameterName))).toEqual(givenValues);
    });
});
