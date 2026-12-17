import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";

import { EnvReader } from "#voltis/modules/Config/Env/EnvReader";

/**
 * The one class that reads the process's environment as Bun holds it.
 * `read()` hands `env()` one variable as it is set, with no coercion,
 * and `readAll()` hands `voltis dev` a copy of the whole environment to
 * pass on to the processes it starts, so the copy must hold every
 * variable, stay apart from the live environment, and carry a variable
 * named `__proto__` as an ordinary one.
 */

const TEST_VARIABLE_NAME = "__VOLTIS_ENVREADER_TEST__";

const FRAMEWORK_ROOT = fileURLToPath(new URL("../../../../../../", import.meta.url));

/**
 * Reads the environment with `readAll()` in a Bun started with only
 * `environment`, and reports how a variable named `__proto__` came
 * through. A variable of that name cannot be set on `Bun.env` from inside
 * a running process, so the test hands it to a new one.
 */
function readProtoVariableInChild(environment: Readonly<Record<string, string>>): unknown
{
    const script =
        "import { EnvReader } from \"#voltis/modules/Config/Env/EnvReader\";" +
        "const all = new EnvReader().readAll();" +
        "process.stdout.write(JSON.stringify({" +
        "isOwn: Object.hasOwn(all, \"__proto__\")," +
        "value: Object.getOwnPropertyDescriptor(all, \"__proto__\")?.value ?? null," +
        "hasPlainPrototype: Object.getPrototypeOf(all) === Object.prototype" +
        "}));";
    const child = Bun.spawnSync([process.execPath, "-e", script], { cwd: FRAMEWORK_ROOT, env: { ...environment } });

    if (child.exitCode !== 0)
    {
        throw new Error(`The child reading the environment failed: ${child.stderr.toString()}`);
    }

    return JSON.parse(child.stdout.toString());
}

describe("EnvReader", () => {
    let originalValue: string | undefined;

    beforeEach(() => {
        originalValue = Bun.env[TEST_VARIABLE_NAME];
    });

    afterEach(() => {
        if (originalValue === undefined)
        {
            delete Bun.env[TEST_VARIABLE_NAME];
            return;
        }

        Bun.env[TEST_VARIABLE_NAME] = originalValue;
    });

    test("returns the value of an environment variable that Bun.env has set", () => {
        Bun.env[TEST_VARIABLE_NAME] = "hello-world";

        const reader = new EnvReader();

        expect(reader.read(TEST_VARIABLE_NAME)).toBe("hello-world");
    });

    test("returns undefined for an environment variable that is not set", () => {
        delete Bun.env[TEST_VARIABLE_NAME];

        const reader = new EnvReader();

        expect(reader.read(TEST_VARIABLE_NAME)).toBeUndefined();
    });

    test("returns the empty string verbatim when an env var is explicitly set to empty (no coercion at the reader layer)", () => {
        Bun.env[TEST_VARIABLE_NAME] = "";

        const reader = new EnvReader();

        expect(reader.read(TEST_VARIABLE_NAME)).toBe("");
    });
});

describe("EnvReader.readAll", () => {
    let originalValue: string | undefined;

    beforeEach(() => {
        originalValue = Bun.env[TEST_VARIABLE_NAME];
    });

    afterEach(() => {
        if (originalValue === undefined)
        {
            delete Bun.env[TEST_VARIABLE_NAME];
            return;
        }

        Bun.env[TEST_VARIABLE_NAME] = originalValue;
    });

    test("holds every variable the environment holds, with its value, the empty string included", () => {
        Bun.env[TEST_VARIABLE_NAME] = "";

        const all = new EnvReader().readAll();

        expect(all[TEST_VARIABLE_NAME]).toBe("");
        expect(Object.keys(all).sort()).toEqual(Object.keys(Bun.env).filter((name) => Bun.env[name] !== undefined).sort());
    });

    test("is a copy: a variable changed afterwards is not seen in it, and changing the copy leaves the environment alone", () => {
        Bun.env[TEST_VARIABLE_NAME] = "before";

        const all = new EnvReader().readAll() as Record<string, string>;

        Bun.env[TEST_VARIABLE_NAME] = "after";
        all["__VOLTIS_ENVREADER_COPY_ONLY__"] = "copy";

        expect(all[TEST_VARIABLE_NAME]).toBe("before");
        expect(Bun.env["__VOLTIS_ENVREADER_COPY_ONLY__"]).toBeUndefined();
    });

    test("carries a variable named __proto__ as its own property, leaving the copy's prototype as it is", () => {
        const environment = Object.fromEntries([["__proto__", "from-shell"]]);

        expect(readProtoVariableInChild(environment)).toEqual({ isOwn: true, value: "from-shell", hasPlainPrototype: true });
    });
});
