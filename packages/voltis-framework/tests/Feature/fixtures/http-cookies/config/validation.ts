/**
 * Minimal validation config so ValidationFrameworkModule.register() passes —
 * supplies the required array-iteration safety cap.
 */
export const validationConfig = {
    maxArrayItems: 1_000,
};
