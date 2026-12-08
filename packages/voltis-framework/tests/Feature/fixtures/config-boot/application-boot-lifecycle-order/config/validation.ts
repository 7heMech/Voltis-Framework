/**
 * Minimal validation config so ValidationFrameworkModule.register() passes
 * during boot tests — supplies the required array-iteration safety cap.
 */
export const validationConfig = {
    maxArrayItems: 1_000,
};
