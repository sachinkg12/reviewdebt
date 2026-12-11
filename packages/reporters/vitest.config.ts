import { defineProject } from 'vitest/config';

export default defineProject({
  test: {
    name: 'reporters',
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
