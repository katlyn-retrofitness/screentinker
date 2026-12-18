'use strict';

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const { db } = require('../db/database');
const { resourceAccess, denyReadOnly } = require('../lib/tenancy');
const { canAdminWorkspace } = require('../lib/permissions');
const { logActivity, getClientIp } = require('../services/activity');
const playerCapabilities = require('../lib/player-capabilities');
const { asText } = require('../lib/api-errors');

const router = express.Router();
router.use(require('../lib/backstop-limiter'));

function workspaceFor(req) {
  if (!req.workspaceId) return null;
  const ws = db.prepare('SELECT * FROM workspaces WHERE id = ?').get(req.workspaceId);
  return ws && resourceAccess(req, ws) ? ws : null;
}

function requireClubAdmin(req, res) {
  const ws = workspaceFor(req);
  if (!ws) {
    res.status(403).json({ error: 'No workspace context' });
    return null;
  }
  if (denyReadOnly(req, res)) return null;
  if (!canAdminWorkspace(db, req.user, ws)) {
    res.status(403).json({ error: 'Only a workspace administrator can manage clubs' });
    return null;
  }
  return ws;
}

function loadClub(req, res) {
  const club = db.prepare('SELECT * FROM clubs WHERE id = ?').get(req.params.id);
  if (club && club.workspace_id !== req.workspaceId) {
    res.status(404).json({ error: 'Club not found' });
    return null;
  }
  const ws = club && db.prepare('SELECT * FROM workspaces WHERE id = ?').get(club.workspace_id);
  if (!club || !ws || !resourceAccess(req, ws)) {
    res.status(404).json({ error: 'Club not found' });
    return null;
  }
  return club;
}

function recordActivity(req, action, description, workspaceId) {
  try {
    logActivity(req.user.id, action, description, null, getClientIp(req), workspaceId);
  } catch (_) {
    // Activity history must not make a successful club change fail.
  }
}

function cleanText(value, field, max, res, required) {
  const parsed = asText(value);
  if (parsed === null) {
    res.status(400).json({ error: `${field} must be text`, field });
    return null;
  }
  const text = parsed.trim();
  if ((!text && required) || text.length > max) {
    res.status(400).json({ error: !text ? `${field} is required` : `${field} is too long`, field });
    return null;
  }
  return text;
}

function androidDevice(deviceId, workspaceId, req, res) {
  const device = db.prepare(`SELECT id, workspace_id, name, status, ip_address, last_heartbeat,
      android_version, app_version, platform, client_type, client_version
    FROM devices WHERE id = ?`).get(deviceId);
  if (!device) {
    res.status(404).json({ error: 'Device not found' });
    return null;
  }
  if (device.workspace_id !== workspaceId) {
    res.status(404).json({ error: 'Device not found' });
    return null;
  }
  if (playerCapabilities.platformFamily(device) !== 'android') {
    res.status(400).json({ error: 'Only Android players can be assigned to a club' });
    return null;
  }
  return device;
}

router.get('/', (req, res) => {
  if (!workspaceFor(req)) return res.json([]);
  const clubs = db.prepare(`
    SELECT c.*, COUNT(cd.device_id) AS device_count,
      SUM(CASE WHEN d.status = 'online' THEN 1 ELSE 0 END) AS online_count
    FROM clubs c
    LEFT JOIN club_devices cd ON cd.club_id = c.id
    LEFT JOIN devices d ON d.id = cd.device_id
    WHERE c.workspace_id = ?
    GROUP BY c.id
    ORDER BY c.name COLLATE NOCASE, c.club_number COLLATE NOCASE
  `).all(req.workspaceId);
  res.json(clubs.map(c => ({ ...c, online_count: c.online_count || 0 })));
});

router.get('/android-devices', (req, res) => {
  if (!workspaceFor(req)) return res.json([]);
  const rows = db.prepare(`
    SELECT d.id, d.name, d.status, d.ip_address, d.last_heartbeat,
      d.android_version, d.app_version, d.platform, d.client_type, d.client_version,
      cd.club_id
    FROM devices d
    LEFT JOIN club_devices cd ON cd.device_id = d.id
    WHERE d.workspace_id = ?
    ORDER BY d.name COLLATE NOCASE, d.id
  `).all(req.workspaceId);
  res.json(rows.filter(d => playerCapabilities.platformFamily(d) === 'android'));
});

router.post('/', (req, res) => {
  const ws = requireClubAdmin(req, res);
  if (!ws) return;
  const name = cleanText(req.body && req.body.name, 'name', 100, res, true);
  if (name === null) return;
  const clubNumber = cleanText(req.body && req.body.club_number, 'club_number', 64, res, true);
  if (clubNumber === null) return;
  const id = uuidv4();
  try {
    db.prepare('INSERT INTO clubs (id, workspace_id, name, club_number) VALUES (?, ?, ?, ?)')
      .run(id, ws.id, name, clubNumber);
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'A club with that number already exists in this workspace' });
    }
    throw error;
  }
  recordActivity(req, 'club_created', `Created club ${name} (${clubNumber})`, ws.id);
  res.status(201).json(db.prepare('SELECT * FROM clubs WHERE id = ?').get(id));
});

router.put('/:id', (req, res) => {
  const ws = requireClubAdmin(req, res);
  if (!ws) return;
  const club = loadClub(req, res);
  if (!club) return;
  const name = req.body && req.body.name !== undefined
    ? cleanText(req.body.name, 'name', 100, res, true) : club.name;
  if (name === null) return;
  const clubNumber = req.body && req.body.club_number !== undefined
    ? cleanText(req.body.club_number, 'club_number', 64, res, true) : club.club_number;
  if (clubNumber === null) return;
  try {
    db.prepare("UPDATE clubs SET name = ?, club_number = ?, updated_at = strftime('%s','now') WHERE id = ?")
      .run(name, clubNumber, club.id);
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT_UNIQUE') {
      return res.status(409).json({ error: 'A club with that number already exists in this workspace' });
    }
    throw error;
  }
  recordActivity(req, 'club_renamed', `Updated club ${club.name} (${club.club_number}) to ${name} (${clubNumber})`, ws.id);
  res.json(db.prepare('SELECT * FROM clubs WHERE id = ?').get(club.id));
});

router.get('/:id/devices', (req, res) => {
  const club = loadClub(req, res);
  if (!club) return;
  const rows = db.prepare(`
    SELECT d.id, d.name, d.status, d.ip_address, d.last_heartbeat,
      d.android_version, d.app_version, d.platform, d.client_type, d.client_version,
      cd.club_id
    FROM devices d
    JOIN club_devices cd ON cd.device_id = d.id
    WHERE cd.club_id = ? AND d.workspace_id = ?
    ORDER BY d.name COLLATE NOCASE, d.id
  `).all(club.id, club.workspace_id);
  res.json(rows.filter(d => playerCapabilities.platformFamily(d) === 'android'));
});

router.put('/:id/devices', (req, res) => {
  const ws = requireClubAdmin(req, res);
  if (!ws) return;
  const club = loadClub(req, res);
  if (!club) return;
  const deviceIds = req.body && req.body.device_ids;
  if (!Array.isArray(deviceIds) || deviceIds.length < 1 || deviceIds.length > 100
      || deviceIds.some(id => typeof id !== 'string' || !id.trim())
      || new Set(deviceIds).size !== deviceIds.length) {
    return res.status(400).json({ error: 'device_ids must contain between 1 and 100 unique device identifiers' });
  }
  const screens = [];
  for (const id of deviceIds) {
    const device = androidDevice(id, club.workspace_id, req, res);
    if (!device) return;
    screens.push(device);
  }
  const alreadyAssigned = db.prepare('SELECT club_id FROM club_devices WHERE device_id = ?');
  if (screens.some(screen => alreadyAssigned.get(screen.id))) {
    return res.status(409).json({ error: 'A selected screen is already assigned to a club. Refresh the list and try again.' });
  }
  db.transaction(() => {
    const assign = db.prepare('INSERT INTO club_devices (device_id, club_id) VALUES (?, ?) ON CONFLICT(device_id) DO UPDATE SET club_id = excluded.club_id');
    for (const screen of screens) assign.run(screen.id, club.id);
  })();
  recordActivity(req, 'club_device_assigned', `Assigned ${screens.length} screen(s) to ${club.name} (${club.club_number})`, ws.id);
  res.json({ success: true, device_ids: screens.map(screen => screen.id), club_id: club.id });
});

router.put('/:id/devices/:deviceId', (req, res) => {
  const ws = requireClubAdmin(req, res);
  if (!ws) return;
  const club = loadClub(req, res);
  if (!club) return;
  const device = androidDevice(req.params.deviceId, club.workspace_id, req, res);
  if (!device) return;
  db.prepare('INSERT INTO club_devices (device_id, club_id) VALUES (?, ?) ON CONFLICT(device_id) DO UPDATE SET club_id = excluded.club_id')
    .run(device.id, club.id);
  recordActivity(req, 'club_device_assigned', `Assigned ${device.name} to ${club.name} (${club.club_number})`, ws.id);
  res.json({ success: true, device_id: device.id, club_id: club.id });
});

router.delete('/:id/devices/:deviceId', (req, res) => {
  const ws = requireClubAdmin(req, res);
  if (!ws) return;
  const club = loadClub(req, res);
  if (!club) return;
  const device = androidDevice(req.params.deviceId, club.workspace_id, req, res);
  if (!device) return;
  const result = db.prepare('DELETE FROM club_devices WHERE device_id = ? AND club_id = ?')
    .run(device.id, club.id);
  if (result.changes) {
    recordActivity(req, 'club_device_unassigned', `Removed ${device.name} from ${club.name} (${club.club_number})`, ws.id);
  }
  res.json({ success: true });
});

module.exports = router;
