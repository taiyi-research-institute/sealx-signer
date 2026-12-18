// Type shim for the per-method lodash submodule imported with its explicit .js path.
//
// We import `lodash/template.js` (not `lodash/template`) on purpose: lodash's per-method
// modules ship as CJS with no exports map, and Node's ESM resolver does NOT do extensionless
// resolution, so the emitted `import ... from 'lodash/template'` would fail under native
// `node --input-type=module` / `import 'sealx-core'`. Importing the real `.js` path keeps that
// import resolvable AND pulls in only this ONE lodash method (never the whole library).
//
// @types/lodash ships the types as `lodash/template` (extensionless), so declare the `.js`
// specifier here as the same function type.
declare module 'lodash/template.js' {
    const template: typeof import('lodash/template');
    export default template;
}
