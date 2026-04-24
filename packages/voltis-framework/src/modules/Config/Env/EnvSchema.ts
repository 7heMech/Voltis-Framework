import type { EnvSchemaDefinition } from "@voltis/modules/Config/Env/Types/EnvSchemaDefinition";

export function defineEnvSchema<SchemaType extends EnvSchemaDefinition>(schema: SchemaType): SchemaType
{
    return schema;
}
