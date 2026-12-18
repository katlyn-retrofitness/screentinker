'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');

process.env.DATA_DIR = require('node:fs').mkdtempSync(path.join(os.tmpdir(), 'st-clubs-'));
process.env.JWT_SECRET = 'test-secret-for-club-folder-routes';

const express = require('express');
const { db } = require('../db/database');
const { requireAuth, generateToken } = require('../middleware/auth');
const { resolveTenancy } = require('../lib/tenancy');

const ORG = 'org-clubs', WS = 'ws-clubs', ADMIN = 'user-clubs-admin', EDITOR = 'user-clubs-editor';
db.prepare("INSERT OR IGNORE INTO users (id,email,password_hash,role) VALUES (?,?,'x','user')")
  .run(ADMIN, 'clubs-admin@example.test');
db.prepare("INSERT OR IGNORE INTO users (id,email,password_hash,role) VALUES (?,?,'x','user')")
  .run(EDITOR, 'clubs-editor@example.test');
db.prepare('INSERT OR IGNORE INTO organizations (id,name,owner_user_id) VALUES (?,?,?)')
  .run(ORG, 'Clubs Org', ADMIN);
db.prepare('INSERT OR IGNORE INTO workspaces (id,organization_id,name) VALUES (?,?,?)')
  .run(WS, ORG, 'Clubs Workspace');
db.prepare('INSERT OR IGNORE INTO workspaces (id,organization_id,name) VALUES (?,?,?)')
  .run('ws-clubs-other', ORG, 'Other Workspace');
db.prepare("INSERT OR IGNORE INTO organization_members (organization_id,user_id,role) VALUES (?,?,'org_owner')")
  .run(ORG, ADMIN);
db.prepare("INSERT OR IGNORE INTO workspace_members (workspace_id,user_id,role) VALUES (?,?,'workspace_editor')")
  .run(WS, EDITOR);
const adminToken = generateToken(db.prepare('SELECT id,email,role FROM users WHERE id = ?').get(ADMIN), WS);
const editorToken = generateToken(db.prepare('SELECT id,email,role FROM users WHERE id = ?').get(EDITOR), WS);

const app = express();
app.use(express.json());
app.use('/api/clubs', requireAuth, resolveTenancy, require('../routes/clubs'));
const server = app.listen(0);
after(() => server.close());

async function call(method, route, token, body) {
  await new Promise(resolve => (server.listening ? resolve() : server.once('listening', resolve)));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/clubs${route}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
}

test('workspace admins manage persistent Android club assignments; editors cannot', async () => {
  const android = 'clubs-android-device';
  const nonAndroid = 'clubs-other-device';
  const foreignAndroid = 'clubs-foreign-device';
  db.prepare("INSERT INTO devices (id,name,workspace_id,status,platform,client_type,android_version) VALUES (?,? ,?,'online','Android 14','apk','14')")
    .run(android, 'Android Display', WS);
  db.prepare("INSERT INTO devices (id,name,workspace_id,status,platform) VALUES (?,? ,?,'online','brightsign')")
    .run(nonAndroid, 'BrightSign Display', WS);
  db.prepare("INSERT INTO devices (id,name,workspace_id,status,platform,client_type,android_version) VALUES (?,? ,?,'online','Android 14','apk','14')")
    .run(foreignAndroid, 'Other Workspace Android', 'ws-clubs-other');

  const denied = await call('POST', '/', editorToken, { name: 'Denied', club_number: '001' });
  assert.equal(denied.status, 403);

  const first = await call('POST', '/', adminToken, { name: 'Brooklyn', club_number: '001' });
  const second = await call('POST', '/', adminToken, { name: 'Queens', club_number: '002' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);

  const listed = await call('GET', '/android-devices', adminToken);
  assert.deepEqual(listed.body.map(d => d.id), [android]);

  assert.equal((await call('PUT', `/${first.body.id}/devices/${android}`, adminToken)).status, 200);
  assert.equal((await call('PUT', `/${second.body.id}/devices/${android}`, adminToken)).status, 200);
  let clubDevices = await call('GET', `/${second.body.id}/devices`, adminToken);
  assert.deepEqual(clubDevices.body.map(d => d.id), [android]);
  assert.equal((await call('PUT', `/${first.body.id}/devices`, adminToken, { device_ids: [android] })).status, 409);

  const clubs = await call('GET', '/', adminToken);
  assert.equal(clubs.body.find(c => c.id === first.body.id).device_count, 0);
  assert.equal(clubs.body.find(c => c.id === second.body.id).device_count, 1);
  assert.equal(clubs.body.find(c => c.id === second.body.id).online_count, 1);

  assert.equal((await call('PUT', `/${second.body.id}/devices/${nonAndroid}`, adminToken)).status, 400);
  assert.equal((await call('PUT', `/${second.body.id}/devices/${foreignAndroid}`, adminToken)).status, 404);
  assert.equal((await call('PUT', `/${first.body.id}/devices`, adminToken, { device_ids: [android, nonAndroid] })).status, 400);
  clubDevices = await call('GET', `/${second.body.id}/devices`, adminToken);
  assert.deepEqual(clubDevices.body.map(d => d.id), [android], 'invalid bulk assignment must not partially move screens');
  assert.equal((await call('DELETE', `/${second.body.id}/devices/${android}`, adminToken)).status, 200);
  clubDevices = await call('GET', `/${second.body.id}/devices`, adminToken);
  assert.deepEqual(clubDevices.body, []);
  assert.ok(db.prepare('SELECT id FROM devices WHERE id = ?').get(android), 'unassigning must retain registration');
  assert.equal(db.prepare('SELECT club_id FROM club_devices WHERE device_id = ?').get(android), undefined);
  const added = await call('PUT', `/${first.body.id}/devices`, adminToken, { device_ids: [android] });
  assert.equal(added.status, 200);
  assert.deepEqual(added.body.device_ids, [android]);
  assert.equal(db.prepare('SELECT club_id FROM club_devices WHERE device_id = ?').get(android).club_id, first.body.id);
});
