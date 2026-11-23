import { test } from 'node:test';
import assert from 'node:assert/strict';
import { camelize, ApiError } from '../src/core/api.js';

test('camelize handles Vaultwarden error bodies with empty keys', () => {
  const body = camelize(JSON.parse('{"Message":"Too many login requests","ValidationErrors":{"":["Too many login requests"]},"error":"","error_description":""}'));
  assert.equal(body.message, 'Too many login requests');
  assert.equal(new ApiError(429, body).message, 'Too many login requests');
});
