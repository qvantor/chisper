module.exports = {
  displayName: 'site',
  preset: '../../jest.preset.js',
  testEnvironment: 'jsdom',
  transform: {
    '^.+\\.[tj]s$': ['babel-jest', { presets: ['@nx/react/babel'] }],
  },
  // @noble/hashes (the schema of the presets the pages of the packs read) is published as ESM only
  transformIgnorePatterns: ['/node_modules/(?!@noble/)'],
  moduleFileExtensions: ['ts', 'js', 'json'],
  moduleNameMapper: { '^@chisper/preset-schema$': '<rootDir>/../../libs/preset-schema/src/index.ts' },
  coverageDirectory: '../../coverage/apps/site',
};
