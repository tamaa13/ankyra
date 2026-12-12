// Stands in for Node's `fs` in the browser bundle: @anchor-lang/core's browser build still mentions it (inside a
// wallet-from-file helper this app never calls). See next.config.ts, turbopack.resolveAlias.
const empty = {};
export default empty;
