/**
 * Minimal validation config so ValidationFrameworkModule.register() passes
 * when the detached child boots — supplies the required array-iteration
 * safety cap.
 */
export const validationConfig = {
    maxArrayItems: 1_000,
};
