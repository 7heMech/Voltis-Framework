import { EnvReader } from "@voltis/modules/Config/Env/EnvReader";
import { EnvValidationError } from "@voltis/modules/Config/Env/EnvValidationError";
import type { EnvValidationIssue } from "@voltis/modules/Config/Env/EnvValidationError";
import type { EnvFieldDefinition } from "@voltis/modules/Config/Env/Types/EnvFieldDefinition";
import type { EnvStringFieldDefinition } from "@voltis/modules/Config/Env/Types/EnvFieldDefinition";
import type { EnvSchemaDefinition } from "@voltis/modules/Config/Env/Types/EnvSchemaDefinition";

type FieldValidationOutcome =
    | { readonly kind: "valid"; readonly value: unknown }
    | { readonly kind: "skipped" }
    | { readonly kind: "invalid"; readonly issue: EnvValidationIssue };

const TRUTHY_BOOLEAN_STRINGS = new Set(["true", "1", "yes"]);
const FALSY_BOOLEAN_STRINGS = new Set(["false", "0", "no"]);
const DECIMAL_NUMBER_STRING_PATTERN = /^-?\d+(?:\.\d+)?$/;

export class EnvSchemaValidator
{
    private readonly envReader: EnvReader;

    public constructor(envReader: EnvReader = new EnvReader())
    {
        this.envReader = envReader;
    }

    public validate(schema: EnvSchemaDefinition): Readonly<Record<string, unknown>>
    {
        const validatedValues: Record<string, unknown> = {};
        const collectedIssues: EnvValidationIssue[] = [];

        for (const [variableName, fieldDefinition] of Object.entries(schema))
        {
            const outcome = this.validateSingleField(variableName, fieldDefinition);

            if (outcome.kind === "invalid")
            {
                collectedIssues.push(outcome.issue);
                continue;
            }

            if (outcome.kind === "valid")
            {
                validatedValues[variableName] = outcome.value;
            }
        }

        if (collectedIssues.length > 0)
        {
            throw new EnvValidationError(collectedIssues);
        }

        return Object.freeze(validatedValues);
    }

    private validateSingleField(
        variableName: string,
        fieldDefinition: EnvFieldDefinition
    ): FieldValidationOutcome
    {
        const rawValue = this.envReader.read(variableName);

        if (rawValue === undefined)
        {
            return this.resolveMissingValue(variableName, fieldDefinition);
        }

        return this.coerceProvidedValue(variableName, fieldDefinition, rawValue);
    }

    private resolveMissingValue(
        variableName: string,
        fieldDefinition: EnvFieldDefinition
    ): FieldValidationOutcome
    {
        const defaultValue = fieldDefinition.default;

        if (defaultValue !== undefined)
        {
            return { kind: "valid", value: defaultValue };
        }

        if (fieldDefinition.optional === true)
        {
            return { kind: "skipped" };
        }

        return {
            kind: "invalid",
            issue: {
                variableName: variableName,
                message: "required env var is missing and has no default",
            },
        };
    }

    private coerceProvidedValue(
        variableName: string,
        fieldDefinition: EnvFieldDefinition,
        rawValue: string
    ): FieldValidationOutcome
    {
        switch (fieldDefinition.type)
        {
            case "string":
                return this.coerceString(variableName, fieldDefinition, rawValue);

            case "number":
                return this.coerceNumber(variableName, rawValue);

            case "boolean":
                return this.coerceBoolean(variableName, rawValue);

            case "enum":
                return this.coerceEnum(variableName, fieldDefinition.values, rawValue);
        }
    }

    private coerceString(
        variableName: string,
        fieldDefinition: EnvStringFieldDefinition,
        rawValue: string
    ): FieldValidationOutcome
    {
        if (fieldDefinition.allowEmpty === false && rawValue === "")
        {
            return {
                kind: "invalid",
                issue: {
                    variableName: variableName,
                    message: "expected a non-empty string",
                },
            };
        }

        return { kind: "valid", value: rawValue };
    }

    private coerceNumber(variableName: string, rawValue: string): FieldValidationOutcome
    {
        if (!DECIMAL_NUMBER_STRING_PATTERN.test(rawValue))
        {
            return this.createInvalidNumberOutcome(variableName, rawValue);
        }

        const numericValue = Number(rawValue);

        if (!Number.isFinite(numericValue))
        {
            return this.createInvalidNumberOutcome(variableName, rawValue);
        }

        return { kind: "valid", value: numericValue };
    }

    private createInvalidNumberOutcome(variableName: string, rawValue: string): FieldValidationOutcome
    {
        return {
            kind: "invalid",
            issue: {
                variableName: variableName,
                message: `expected a decimal number, received ${JSON.stringify(rawValue)}`,
            },
        };
    }

    private coerceBoolean(variableName: string, rawValue: string): FieldValidationOutcome
    {
        const normalisedValue = rawValue.toLowerCase();

        if (TRUTHY_BOOLEAN_STRINGS.has(normalisedValue))
        {
            return { kind: "valid", value: true };
        }

        if (FALSY_BOOLEAN_STRINGS.has(normalisedValue))
        {
            return { kind: "valid", value: false };
        }

        return {
            kind: "invalid",
            issue: {
                variableName: variableName,
                message: `expected boolean ('true'/'false'/'1'/'0'/'yes'/'no'), received ${JSON.stringify(rawValue)}`,
            },
        };
    }

    private coerceEnum(
        variableName: string,
        allowedValues: readonly string[],
        rawValue: string
    ): FieldValidationOutcome
    {
        if (allowedValues.includes(rawValue))
        {
            return { kind: "valid", value: rawValue };
        }

        const formattedAllowedValues = allowedValues
            .map(function quoteValue(value): string
            {
                return JSON.stringify(value);
            })
            .join(", ");

        return {
            kind: "invalid",
            issue: {
                variableName: variableName,
                message: `expected one of [${formattedAllowedValues}], received ${JSON.stringify(rawValue)}`,
            },
        };
    }
}
