import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EnvReader } from "#voltis/modules/Config/Env/EnvReader";

const TEST_VARIABLE_NAME = "__VOLTIS_ENVREADER_TEST__";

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
