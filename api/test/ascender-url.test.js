const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { startStack } = require('../testing/helpers');

let stack;
let admin;
let alice;
let newUrl;
let target;
let lastPath;

test.before(async () => {
  stack = await startStack({ AWX_CONNECTOR_URL: 'true' });
  const original = new URL(stack.ascender.url);
  target = http.createServer((req, res) => {
    lastPath = req.url;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: 'test-new-url' }));
  });
  await new Promise((resolve) => { target.listen(0, '127.0.0.1', resolve); });
  newUrl = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (target.address()).port}`;
  process.env.AWX_ALLOWED_ORIGINS = `${original.origin},${newUrl}`;
  await stack.db.query("UPDATE connectors SET endpoint = $1 WHERE kind = 'ascender'", [original.origin]);
  admin = await stack.login('admin');
  alice = await stack.login('alice');
});

test.after(async () => {
  await new Promise((resolve) => { target.close(resolve); });
  await stack.stop();
});

test("l'initialisation manuelle enregistre l'URL et révoque les anciennes sessions", async () => {
  const installer = fs.readFileSync(path.join(__dirname, '..', '..', 'deploy', 'compose', 'production', 'install.sh'), 'utf8');
  const statement = installer.match(/"(WITH changed AS \(UPDATE connectors.+SELECT count\(\*\) FROM changed;)"/);
  assert.ok(statement, 'requête d’initialisation absente de l’installateur');
  await stack.db.query("UPDATE connectors SET endpoint = '—' WHERE kind = 'ascender'");
  const sql = statement[1].replace(/:'url'/g, '$1');
  const result = await stack.db.query(sql, [stack.ascender.url]);
  assert.equal(Number(result.rows[0].count), 1);
  assert.equal(Number((await stack.db.query('SELECT count(*) FROM auth_sessions')).rows[0].count), 0);
  assert.equal(Number((await stack.db.query(sql, [newUrl])).rows[0].count), 0);
  admin = await stack.login('admin');
  alice = await stack.login('alice');
});

test('URL Ascender : validation, confirmation et accès administrateur', async () => {
  const path = '/api/connectors/cn-ascender';
  const denied = await stack.call('PATCH', path, {
    cookie: alice, body: { endpoint: newUrl, sameInstance: true },
  });
  assert.equal(denied.status, 403);
  const unconfirmed = await stack.call('PATCH', path, { cookie: admin, body: { endpoint: newUrl } });
  assert.equal(unconfirmed.status, 400);
  assert.equal(unconfirmed.body.error, 'ascender_same_instance_confirmation_required');
  const forbidden = await stack.call('PATCH', path, {
    cookie: admin, body: { endpoint: 'https://other.example', sameInstance: true },
  });
  assert.equal(forbidden.status, 400);
  assert.equal(forbidden.body.error, 'ascender_origin_forbidden');
  const credentials = await stack.call('PATCH', path, {
    cookie: admin, body: { endpoint: `http://user:password@127.0.0.1:${new URL(newUrl).port}`, sameInstance: true },
  });
  assert.equal(credentials.status, 400);
  const unchanged = await stack.call('PATCH', path, {
    cookie: admin, body: { endpoint: `${stack.ascender.url}/api/v2/` },
  });
  assert.equal(unchanged.status, 200);
  assert.equal((await stack.call('GET', '/api/connectors', { cookie: admin })).status, 200);
});

test('en production seules les origines HTTPS explicitement autorisées sont acceptées', () => {
  const awx = require('../src/awx');
  const previous = process.env.NODE_ENV;
  const previousOrigins = process.env.AWX_ALLOWED_ORIGINS;
  try {
    process.env.NODE_ENV = 'production';
    process.env.AWX_ALLOWED_ORIGINS = 'https://awx.test';
    assert.equal(awx.normalizeConnectorUrl('https://awx.test/api/v2/'), 'https://awx.test');
    assert.throws(() => awx.normalizeConnectorUrl('http://awx.test'));
    assert.throws(() => awx.normalizeConnectorUrl('https://other.test'));
    assert.throws(() => awx.normalizeConnectorUrl('https://awx.test?token=secret'));
  } finally {
    process.env.NODE_ENV = previous;
    process.env.AWX_ALLOWED_ORIGINS = previousOrigins;
  }
});

test('le changement déconnecte les sessions et dirige le SSO et les liens vers la nouvelle URL', async () => {
  const result = await stack.call('PATCH', '/api/connectors/cn-ascender', {
    cookie: admin, body: { endpoint: `${newUrl}/api/v2/`, sameInstance: true },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.endpoint, `${newUrl}/api/v2/`);
  assert.equal(result.body.endpointEditable, true);
  assert.equal((await stack.call('GET', '/api/connectors', { cookie: admin })).status, 401);
  assert.equal((await stack.call('GET', '/api/connectors', { cookie: alice })).status, 401);
  const sessions = await stack.db.query('SELECT count(*)::int AS n FROM auth_sessions');
  assert.equal(sessions.rows[0].n, 0);

  const login = await stack.call('GET', '/api/auth/login');
  assert.equal(login.status, 302);
  assert.equal(new URL(login.headers.get('location')).origin, newUrl);
  const awx = require('../src/awx');
  assert.equal(await awx.jobUrl(42), `${newUrl}/#/jobs/playbook/42`);
  assert.equal((await awx.ping()).version, 'test-new-url');
  assert.equal(lastPath, '/api/v2/ping/');
  assert.notEqual(process.env.AWX_BASE_URL, newUrl);
});
