import packageDefinition from "../package.json" with { type: "json" };

/**
 * The version of the framework that is running, read from its own
 * `package.json`, so it is never a second copy to keep in step.
 */
export const VOLTIS_VERSION: string = packageDefinition.version;
