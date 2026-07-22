import { expect, test } from 'vitest';

import { classify } from './branch.js';

test('covers only one branch for the negative coverage fixture', () => {
  expect(classify(true)).toBe('covered');
});
