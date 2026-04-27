import type {
    EnvFieldDefinition,
    EnvStringFieldDefinition,
    EnvNumberFieldDefinition,
    EnvBooleanFieldDefinition,
    EnvEnumFieldDefinition,
} from "@voltis/modules/Config/Env/Types/EnvFieldDefinition";
import type { EnvSchemaDefinition } from "@voltis/modules/Config/Env/Types/EnvSchemaDefinition";

type ResolveFieldType<FieldType extends EnvFieldDefinition> =
    FieldType extends EnvStringFieldDefinition ? string :
    FieldType extends EnvNumberFieldDefinition ? number :
    FieldType extends EnvBooleanFieldDefinition ? boolean :
    FieldType extends EnvEnumFieldDefinition<infer ValueType> ? ValueType :
    never;

type IsOptionalField<FieldType extends EnvFieldDefinition> =
    FieldType extends { readonly optional: true }
        ? (FieldType extends { readonly default: unknown } ? false : true)
        : false;

export type ValidatedEnv<SchemaType extends EnvSchemaDefinition> = {
    readonly [KeyName in keyof SchemaType]:
        IsOptionalField<SchemaType[KeyName]> extends true
            ? ResolveFieldType<SchemaType[KeyName]> | undefined
            : ResolveFieldType<SchemaType[KeyName]>;
};
