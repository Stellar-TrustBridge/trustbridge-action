/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest',
  transform: {
    '^.+\\.tsx?$': ['ts-jest', { tsconfig: 'tsconfig.test.json', isolatedModules: true }],
  },
  testEnvironment: 'node',
  roots: ['<rootDir>/__tests__'],
  testMatch: ['**/*.test.ts'],
  setupFilesAfterEnv: ['<rootDir>/__tests__/setup/network-guard.ts'],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.d.ts'],
  coverageDirectory: 'coverage',
  coverageThreshold: {
    global: {
      branches: 55,
      functions: 75,
      lines: 70,
      statements: 70,
    },
    './src/horizon.ts': {
      branches: 60,
      functions: 70,
      lines: 70,
      statements: 70,
    },
    './src/checks.ts': {
      branches: 55,
      functions: 75,
      lines: 70,
      statements: 70,
    },
    './src/sarifSchema.ts': {
      branches: 80,
    },
  },
  clearMocks: true,
};
