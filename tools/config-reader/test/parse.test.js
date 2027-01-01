const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const ini = require('ini');

test('sample.ini is parsed as before', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'sample.ini'), 'utf-8');
  assert.deepStrictEqual(ini.parse(text), {
    server: { host: 'localhost', port: '8080' },
    database: { name: 'demo', debug: true },
  });
});

test('a [__proto__] section does not pollute Object.prototype', () => {
  ini.parse('[__proto__]\npolluted = yes\n');
  assert.strictEqual({}.polluted, undefined);
  assert.strictEqual(Object.prototype.polluted, undefined);
});
