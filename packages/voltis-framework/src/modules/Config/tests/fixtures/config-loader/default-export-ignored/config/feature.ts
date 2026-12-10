// The loader should ignore `default` exports and use the single remaining named export.
// eslint-disable-next-line no-restricted-syntax -- the default export the loader must pass over is the shape under test
export default { fromDefault: true };
export const featureConfig = { fromNamed: true };
