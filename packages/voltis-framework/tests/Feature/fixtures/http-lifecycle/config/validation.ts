// Minimal validation config so ValidationFrameworkModule.register() passes
// when this http-lifecycle fixture boots — supplies the required
// array-iteration safety cap.
export const validationConfig = {
    maxArrayItems: 1_000,
};
