/**
 * This fixture has no env.schema.ts. The Bootstrapper should still load config files
 * that do not depend on env() calls.
 */
export const staticConfig = {
    feature: "enabled",
};
