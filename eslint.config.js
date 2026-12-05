const { defineConfig, globalIgnores } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  globalIgnores([
    '.expo/**',
    'dist/**',
    'node_modules/**',
    'parking-layer.js',
    'stubs/**',
    // The API server (Node, CommonJS) is checked by its own strict tsc build;
    // the Expo/React Native lint rules do not apply to it.
    'backend/**',
  ]),
  expoConfig,
  {
    rules: {
      'no-console': ['warn', { allow: ['warn', 'error'] }],
    },
  },
]);
