/**
 * Minimal validation config so ValidationFrameworkModule.register()
 * passes during the queue fixture's full boots — supplies the required
 * array-iteration safety cap.
 */
export const validationConfig = {
    maxArrayItems: 1_000,
};
