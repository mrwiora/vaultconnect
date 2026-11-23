import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generatePassword, normalizeGenerator, entropyBits, DEFAULT_GENERATOR } from '../src/core/generator.js';

test('default password: 20 chars with every class', () => {
  for (let i = 0; i < 200; i++) {
    const p = generatePassword();
    assert.equal(p.length, 20);
    assert.match(p, /[A-Z]/); assert.match(p, /[a-z]/); assert.match(p, /[0-9]/); assert.match(p, /[^A-Za-z0-9]/);
    assert.doesNotMatch(p, /[IOl01]/);
  }
});

test('options respected', () => {
  assert.match(generatePassword({ length: 12, special: false, upper: false }), /^[a-z2-9]{12}$/);
  assert.throws(() => generatePassword({ upper: false, lower: false, digits: false, special: false }));
});

test('no obvious bias', () => {
  const counts = {};
  for (let i = 0; i < 2000; i++) for (const c of generatePassword({ special: false, upper: false, lower: false, length: 10 })) counts[c] = (counts[c] ?? 0) + 1;
  const v = Object.values(counts);
  assert.equal(v.length, 8);
  assert.ok(Math.max(...v) / Math.min(...v) < 1.2);
});

test('settings are normalised', () => {
  assert.deepEqual(normalizeGenerator(undefined), DEFAULT_GENERATOR);
  assert.equal(normalizeGenerator({ length: 3 }).length, 8);
  assert.equal(normalizeGenerator({ length: 1000 }).length, 128);
  assert.equal(normalizeGenerator({ length: '30' }).length, 20);
  const none = normalizeGenerator({ upper: false, lower: false, digits: false, special: false });
  assert.ok(none.lower, 'at least one set stays on');
  assert.match(generatePassword(normalizeGenerator({ length: 40, special: false })), /^[A-Za-z2-9]{40}$/);
});

test('strength estimate', () => {
  assert.equal(entropyBits(), Math.floor(20 * Math.log2(24 + 25 + 8 + 13)));
  assert.equal(entropyBits({ upper: false, lower: false, special: false, length: 10 }), 30);
});
