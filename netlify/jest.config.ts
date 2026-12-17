/* eslint-disable */
module.exports = {
  displayName: 'netlify',
  // function specs live in tests/: Netlify deploys every file in functions/ as a function
  preset: '../jest.preset.js',
  testEnvironment: 'node',
  // babel only strips types and converts to CommonJS (ts-jest emits ESM for .mts),
  // types are checked by `npm run typecheck`; .cjs too: ts-jest of the preset would lower the private fields of
  // the errors of better-call into code that throws
  transform: {
    '^.+\\.[cm]?[tj]s$': [
      'babel-jest',
      {
        babelrc: false,
        configFile: false,
        presets: ['@babel/preset-typescript'],
        plugins: ['@babel/plugin-transform-modules-commonjs'],
      },
    ],
  },
  // published as ESM only: @noble/hashes (the hash of a preset), Better Auth and what it imports
  transformIgnorePatterns: [
    '/node_modules/(?!(@noble|better-auth|@better-auth|better-call|@better-fetch|jose|rou3|defu|nanostores|kysely|kysely-postgres-js|postgres)/)',
  ],
  // specs import functions as `./presets.mjs`, TypeScript maps it to presets.mts
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.mjs$': '$1',
  },
  moduleFileExtensions: ['ts', 'mts', 'js', 'mjs', 'json'],
  coverageDirectory: '../coverage/netlify',
};
