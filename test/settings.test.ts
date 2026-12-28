import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withDefaults } from '../src/settings.ts';

test('Nebula stays on for whoever used it before there was a setting', () => {
  assert.deepEqual(withDefaults(undefined), { hideShorts: false, useNebula: true, preferNebula: true });
  assert.equal(withDefaults({ hideShorts: true, preferNebula: false }).useNebula, true);
  assert.equal(withDefaults({ useNebula: false }).useNebula, false);
});
