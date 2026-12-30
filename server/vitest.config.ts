import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', environment: 'node', include: ['tests/unit/**/*.test.ts'] } },
      {
        // Needs the databases from docker-compose.yml. Fails, rather than skips, without them.
        // Files run one at a time (see package.json), because some briefly add an index that
        // others expect to be absent.
        // Both PostgreSQL and MongoDB tests use databases of their own, qlens_integration_test,
        // created and seeded by the global setup and dropped afterwards, so they never change
        // your working datasets and never depend on what you did in them.
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.test.ts'],
          testTimeout: 15_000,
          globalSetup: ['tests/integration/setup/test-database.ts'],
          env: { POSTGRES_DB: 'qlens_integration_test', MONGO_DB: 'qlens_integration_test' },
        },
      },
    ],
  },
});
