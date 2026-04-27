type EnvFieldBase = {
    readonly optional?: true;
};

export type EnvStringFieldDefinition = EnvFieldBase & {
    readonly type: "string";
    readonly default?: string;
    readonly allowEmpty?: false;
};

export type EnvNumberFieldDefinition = EnvFieldBase & {
    readonly type: "number";
    readonly default?: number;
};

export type EnvBooleanFieldDefinition = EnvFieldBase & {
    readonly type: "boolean";
    readonly default?: boolean;
};

export type EnvEnumFieldDefinition<ValueType extends string = string> = EnvFieldBase & {
    readonly type: "enum";
    readonly values: readonly ValueType[];
    readonly default?: ValueType;
};

export type EnvFieldDefinition =
    | EnvStringFieldDefinition
    | EnvNumberFieldDefinition
    | EnvBooleanFieldDefinition
    | EnvEnumFieldDefinition;
