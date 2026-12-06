import { describe, expect, it } from 'vitest';

import { inspectSchema } from '../renderer/schema';
import schemas from './backendSchemas.json';

describe('backend UI schemas accepted by the renderer contract', () => {
  for (const [appId, schema] of Object.entries(schemas)) {
    it(`${appId} is a valid versioned schema`, () => {
      const result = inspectSchema(schema);
      expect(result, JSON.stringify(result.errors)).toEqual({ valid: true, errors: [] });
    });
  }
});
