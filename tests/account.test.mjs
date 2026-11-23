import { test } from 'node:test';
import assert from 'node:assert/strict';

test('the login salt is the email address; the server cannot choose another one', async () => {
  const { loginSalt } = await import('../src/core/account.js');
  assert.equal(loginSalt(' Alice@Example.com ', {}), 'alice@example.com');
  assert.equal(loginSalt('alice@example.com', { salt: 'Alice@example.com' }), 'alice@example.com');
  for (const salt of ['', ' ', 'shared-salt', 'bob@example.com', 42]) {
    assert.throws(() => loginSalt('alice@example.com', { salt }), /unexpected password salt/, String(salt));
  }
});
