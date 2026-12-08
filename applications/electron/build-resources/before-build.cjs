// electron-builder `beforeBuild` hook. Resolving to false tells electron-builder that node_modules are handled
// outside of it: it neither rebuilds native modules (`yarn build` already did, for Electron) nor copies
// node_modules into the app. Forge's production build bundles every JavaScript dependency into lib/ and copies
// the native files next to the bundles; after-pack.cjs swaps them per architecture.
'use strict';

module.exports = async function beforeBuild() {
    return false;
};
