import test from 'node:test';
import assert from 'node:assert/strict';
import { allowNativeRequest } from '../src/native-security.js';

const valid = { host: '127.0.0.1:5289', origin: 'http://127.0.0.1:5289', 'content-type': 'application/json' };
test('interface local pode ativar e parar captura', () => {
  assert.equal(allowNativeRequest('POST', valid, 5289), true);
});
test('site externo e corpo simples não podem acionar captura', () => {
  assert.equal(allowNativeRequest('POST', { ...valid, origin: 'https://example.org' }, 5289), false);
  assert.equal(allowNativeRequest('POST', { ...valid, origin: undefined }, 5289), false);
  assert.equal(allowNativeRequest('POST', { ...valid, 'content-type': 'text/plain' }, 5289), false);
});
test('requisições com host diferente são recusadas', () => {
  assert.equal(allowNativeRequest('GET', { host: 'attacker.example:5289' }, 5289), false);
  assert.equal(allowNativeRequest('GET', { host: '127.0.0.1:5289' }, 5289), true);
});
