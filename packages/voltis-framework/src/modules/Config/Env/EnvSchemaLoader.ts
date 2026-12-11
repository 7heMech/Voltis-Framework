import { existsSync } from "node:fs";
import { join as joinPath } from "node:path";
import type { EnvSchemaDefinition } from "#voltis/modules/Config/Env/Types/EnvSchemaDefinition";

const ENV_SCHEMA_FILE_NAME = "env.schema.ts";
const EXPECTED_EXPORT_NAME = "envSchema";

export class EnvSchemaLoader
{
    public async load(basePath: string): Promise<EnvSchemaDefinition | null>
    {
        const schemaFilePath = joinPath(basePath, ENV_SCHEMA_FILE_NAME);

        if (!existsSync(schemaFilePath))
        {
            return null;
        }

        const importedModule: Record<string, unknown> = await import(schemaFilePath);
        const exportedValue = importedModule[EXPECTED_EXPORT_NAME];

        if (exportedValue === undefined)
        {
            throw new Error(
                `env.schema.ts at '${schemaFilePath}' does not export a value named '${EXPECTED_EXPORT_NAME}'. ` +
                `Expected: export const envSchema = defineEnvSchema({ ... });`
            );
        }

        this.assertIsSchemaObject(exportedValue, schemaFilePath);

        return exportedValue;
    }

    private assertIsSchemaObject(value: unknown, schemaFilePath: string): asserts value is EnvSchemaDefinition
    {
        if (typeof value !== "object" || value === null || Array.isArray(value))
        {
            throw new Error(
                `env.schema.ts at '${schemaFilePath}' exported 'envSchema' is not an object. ` +
                `Expected: export const envSchema = defineEnvSchema({ ... });`
            );
        }
    }
}
