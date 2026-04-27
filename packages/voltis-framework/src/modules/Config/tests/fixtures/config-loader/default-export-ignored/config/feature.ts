// The loader should ignore `default` exports and use the single remaining named export.
export default { fromDefault: true };
export const featureConfig = { fromNamed: true };
