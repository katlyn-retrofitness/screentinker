import { api } from '../api.js';
import { esc, livenessBadge, canWrite, isPlatformAdmin } from '../utils.js';
import { showToast } from '../components/toast.js';
import { openDialog, promptDialog } from '../components/library/dialog.js';
import { t, tn } from '../i18n.js';
import { selectedRemoteOrg } from '../components/workspace-switcher.js';

let controller = null;
let clubs = [];
let devices = [];
let expanded = new Set();
let unassignedExpanded = true;
let host = null;
let query = '';

function canManageClubs() {
  try {
    const user = JSON.parse(localStorage.getItem('user') || 'null');
    return canWrite('admin') || isPlatformAdmin(user)
      || (user && ['org_owner', 'org_admin'].includes(user.current_org_role));
  } catch (_) {
    return canWrite('admin');
  }
}

function connectedTime(timestamp) {
  if (!timestamp) return t('clubs.never_connected');
  return new Date(timestamp * 1000).toLocaleString();
}

function deviceMatches(device, value) {
  const search = value.toLowerCase();
  return `${device.name || ''} ${device.id || ''} ${device.ip_address || ''} ${device.app_version || ''} ${device.android_version || ''}`
    .toLowerCase().includes(search);
}

function deviceRow(device, clubId) {
  const badge = livenessBadge(device, { short: true });
  const selected = device.club_id || '';
  return `<tr>
    <td><a href="#/device/${encodeURIComponent(device.id)}">${esc(device.name || t('clubs.unnamed_device'))}</a></td>
    <td class="club-device-id">${esc(device.id)}</td>
    <td>${esc(device.ip_address || '—')}</td>
    <td><span class="device-status-badge ${esc(badge.state)}">${esc(badge.label)}</span></td>
    <td>${esc(connectedTime(device.last_heartbeat))}</td>
    <td>${esc([device.android_version, device.app_version && `v${device.app_version}`].filter(Boolean).join(' · ') || '—')}</td>
    <td>${canManageClubs() ? `<select class="club-device-assignment" aria-label="${esc(t('clubs.assign_device', { name: device.name || device.id }))}" data-device-id="${esc(device.id)}" data-current-club="${esc(clubId || '')}">
      <option value="">${esc(t('clubs.unassigned'))}</option>
      ${clubs.map(c => `<option value="${esc(c.id)}"${c.id === selected ? ' selected' : ''}>${esc(c.name)} (${esc(c.club_number)})</option>`).join('')}
    </select>` : esc(clubs.find(c => c.id === selected)?.name || t('clubs.unassigned'))}</td>
  </tr>`;
}

function deviceTable(rows, clubId) {
  if (!rows.length) return `<p class="text-muted">${esc(t('clubs.no_screens'))}</p>`;
  return `<div class="table-wrap"><table class="club-device-table">
    <thead><tr>
      <th>${esc(t('clubs.device_name'))}</th><th>${esc(t('clubs.device_id'))}</th><th>${esc(t('clubs.ip_address'))}</th>
      <th>${esc(t('clubs.connection'))}</th><th>${esc(t('clubs.last_connected'))}</th><th>${esc(t('clubs.version'))}</th><th>${esc(t('clubs.club'))}</th>
    </tr></thead><tbody>${rows.map(d => deviceRow(d, clubId)).join('')}</tbody>
  </table></div>`;
}

function filteredDevices(source, search) {
  return search ? source.filter(d => deviceMatches(d, search)) : source;
}

function draw() {
  if (!host) return;
  const search = query.trim();
  const matchingClubs = clubs.filter(c => !search
    || `${c.name} ${c.club_number}`.toLowerCase().includes(search.toLowerCase())
    || filteredDevices(devices.filter(d => d.club_id === c.id), search).length);
  const rows = matchingClubs.map(c => {
    const members = filteredDevices(devices.filter(d => d.club_id === c.id), search);
    const expandedNow = expanded.has(c.id) || !!search;
    const state = Number(c.device_count) === 0 ? t('clubs.no_devices_short')
      : Number(c.online_count) === Number(c.device_count)
        ? t('clubs.all_online')
        : Number(c.online_count) === 0
          ? t('clubs.all_offline')
          : t('clubs.some_online', { online: c.online_count, total: c.device_count });
    return `<section class="card club-folder">
      <div class="club-folder-header">
        <button type="button" class="club-folder-toggle" data-action="toggle-club" data-club-id="${esc(c.id)}" aria-expanded="${expandedNow}">
          <span aria-hidden="true">${expandedNow ? '▾' : '▸'}</span>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
          <strong>${esc(c.name)}</strong><span class="club-folder-number">${esc(t('clubs.club_number', { number: c.club_number }))}</span>
        </button>
        <span class="club-folder-summary">${esc(tn('clubs.device_count', Number(c.device_count)))} · ${esc(state)}</span>
        ${canManageClubs() ? `<div class="club-folder-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="add-screens" data-club-id="${esc(c.id)}">${esc(t('clubs.add_screens'))}</button>
          <button type="button" class="btn btn-secondary btn-sm" data-action="rename-club" data-club-id="${esc(c.id)}">${esc(t('clubs.rename'))}</button>
        </div>` : ''}
      </div>
      ${expandedNow ? `<div class="club-folder-content">${deviceTable(members, c.id)}</div>` : ''}
    </section>`;
  }).join('');
  const unassigned = filteredDevices(devices.filter(d => !d.club_id), search);
  const showUnassigned = !search || unassigned.length > 0;
  // security-ok(dom-html-sink): Dynamic values are escaped; translations come from trusted locale files.
  host.innerHTML = `
    <div class="page-header">
      <div><h1>${esc(t('clubs.title'))}</h1><p class="text-muted">${esc(t('clubs.description'))}</p></div>
      ${canManageClubs() ? `<button type="button" class="btn btn-primary" data-action="create-club">${esc(t('clubs.create'))}</button>` : ''}
    </div>
    <div class="page-toolbar">
      <input type="search" class="form-control club-search" aria-label="${esc(t('clubs.search'))}" placeholder="${esc(t('clubs.search_placeholder'))}" value="${esc(query)}">
      <span class="text-muted">${esc(tn('clubs.club_count', clubs.length))}</span>
    </div>
    <div class="club-folder-list">${rows || `<p class="text-muted">${esc(search ? t('clubs.no_search_results') : t('clubs.no_clubs'))}</p>`}</div>
    ${showUnassigned ? `<section class="card club-folder club-unassigned">
      <div class="club-folder-header">
        <button type="button" class="club-folder-toggle" data-action="toggle-unassigned" aria-expanded="${unassignedExpanded || !!search}">
          <span aria-hidden="true">${unassignedExpanded || search ? '▾' : '▸'}</span>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
          <strong>${esc(t('clubs.unassigned'))}</strong>
        </button>
        <span class="club-folder-summary">${esc(tn('clubs.device_count', unassigned.length))}</span>
      </div>
      ${unassignedExpanded || search ? `<div class="club-folder-content">${deviceTable(unassigned, null)}</div>` : ''}
    </section>` : ''}`;
}

async function reload() {
  if (!host) return;
  try {
    const [clubRows, deviceRows] = await Promise.all([api.getClubs(), api.getClubAndroidDevices()]);
    clubs = Array.isArray(clubRows) ? clubRows : [];
    devices = Array.isArray(deviceRows) ? deviceRows : [];
    for (const club of clubs) expanded.add(club.id);
    draw();
  } catch (error) {
    showToast(error.message, 'error');
  }
}

async function createClub() {
  const name = (await promptDialog({ label: t('clubs.prompt_name') }))?.trim();
  if (!name) return;
  const clubNumber = (await promptDialog({ label: t('clubs.prompt_number') }))?.trim();
  if (!clubNumber) return;
  await api.createClub({ name, club_number: clubNumber });
  showToast(t('clubs.created'), 'success');
  await reload();
}

async function renameClub(club) {
  const name = (await promptDialog({ label: t('clubs.prompt_name'), value: club.name }))?.trim();
  if (!name) return;
  const clubNumber = (await promptDialog({ label: t('clubs.prompt_number'), value: club.club_number }))?.trim();
  if (!clubNumber) return;
  await api.updateClub(club.id, { name, club_number: clubNumber });
  showToast(t('clubs.updated'), 'success');
  await reload();
}

function addScreensDialog(club) {
  const available = devices.filter(device => !device.club_id);
  const rows = available.map(device => {
    const badge = livenessBadge(device, { short: true });
    return `<label class="club-add-screen" data-search="${esc(`${device.name || ''} ${device.id} ${device.ip_address || ''}`.toLowerCase())}">
      <input type="checkbox" value="${esc(device.id)}">
      <span class="club-add-screen-details">
        <strong>${esc(device.name || t('clubs.unnamed_device'))}</strong>
        <span>${esc(device.id)}${device.ip_address ? ` · ${esc(device.ip_address)}` : ''}</span>
      </span>
      <span class="device-status-badge ${esc(badge.state)}">${esc(badge.label)}</span>
    </label>`;
  }).join('');
  const dialog = openDialog({
    title: t('clubs.add_screens_title', { club: club.name }),
    size: 'lg',
    initialFocus: '#clubAddSearch',
    html: `<p class="text-muted">${esc(t('clubs.add_screens_help'))}</p>
      ${available.length ? `<input id="clubAddSearch" type="search" class="form-control" aria-label="${esc(t('clubs.search_screens'))}" placeholder="${esc(t('clubs.search_screens_placeholder'))}">
        <div class="club-add-screen-list">${rows}<p class="text-muted club-add-screen-empty" hidden>${esc(t('clubs.no_matching_screens'))}</p></div>` : `<p class="text-muted">${esc(t('clubs.no_unassigned_screens'))}</p>`}
      <div class="lib-dialog-actions">
        <button type="button" class="btn btn-secondary" data-add-cancel>${esc(t('common.cancel'))}</button>
        <button type="button" class="btn btn-primary" data-add-confirm disabled>${esc(t('clubs.add_selected_screens'))}</button>
      </div>`,
  });
  const search = dialog.body.querySelector('#clubAddSearch');
  const addButton = dialog.body.querySelector('[data-add-confirm]');
  const checkboxes = [...dialog.body.querySelectorAll('.club-add-screen input[type="checkbox"]')];
  const updateSelection = () => {
    const count = checkboxes.filter(input => input.checked).length;
    addButton.disabled = count === 0;
    addButton.textContent = tn('clubs.add_selected_count', count);
  };
  if (search) {
    search.addEventListener('input', () => {
      const term = search.value.trim().toLowerCase();
      let shown = 0;
      for (const row of dialog.body.querySelectorAll('.club-add-screen')) {
        row.hidden = !!term && !row.dataset.search.includes(term);
        if (!row.hidden) shown++;
      }
      dialog.body.querySelector('.club-add-screen-empty').hidden = shown > 0;
    });
  }
  dialog.body.addEventListener('change', updateSelection);
  dialog.body.querySelector('[data-add-cancel]').addEventListener('click', () => dialog.close());
  addButton.addEventListener('click', async () => {
    const ids = checkboxes.filter(input => input.checked).map(input => input.value);
    if (!ids.length) return;
    addButton.disabled = true;
    try {
      await api.assignClubDevices(club.id, ids);
      dialog.close();
      showToast(tn('clubs.screens_added', ids.length), 'success');
      await reload();
    } catch (error) {
      showToast(error.message, 'error');
      if (error.status === 409) {
        dialog.close();
        await reload();
      } else {
        updateSelection();
      }
    }
  });
}

async function onChange(event) {
  const select = event.target.closest('.club-device-assignment');
  if (!select) return;
  const deviceId = select.dataset.deviceId;
  const from = select.dataset.currentClub;
  const to = select.value;
  try {
    if (to) await api.assignClubDevice(to, deviceId);
    else if (from) await api.unassignClubDevice(from, deviceId);
    showToast(t(to ? 'clubs.device_assigned' : 'clubs.device_unassigned'), 'success');
    await reload();
  } catch (error) {
    showToast(error.message, 'error');
    select.value = from;
  }
}

async function onClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  if (action === 'toggle-club') {
    const id = button.dataset.clubId;
    if (expanded.has(id)) expanded.delete(id); else expanded.add(id);
    draw();
  } else if (action === 'toggle-unassigned') {
    unassignedExpanded = !unassignedExpanded;
    draw();
  } else if (action === 'create-club') {
    try { await createClub(); } catch (error) { showToast(error.message, 'error'); }
  } else if (action === 'add-screens') {
    const club = clubs.find(c => c.id === button.dataset.clubId);
    if (club) addScreensDialog(club);
  } else if (action === 'rename-club') {
    const club = clubs.find(c => c.id === button.dataset.clubId);
    if (club) {
      try { await renameClub(club); } catch (error) { showToast(error.message, 'error'); }
    }
  }
}

export function render(container) {
  cleanup();
  controller = new AbortController();
  const { signal } = controller;
  if (selectedRemoteOrg()) {
    container.innerHTML = `<div class="page-header"><div><h1>${esc(t('clubs.title'))}</h1></div></div><p class="corp-notice">${esc(t('clubs.remote_unavailable'))}</p>`;
    return;
  }
  expanded = new Set();
  query = '';
  unassignedExpanded = true;
  container.innerHTML = `<div class="club-explorer" id="clubExplorer"><div class="page-header"><div><h1>${esc(t('clubs.title'))}</h1></div></div></div>`;
  host = container.querySelector('#clubExplorer');
  host.addEventListener('click', onClick, { signal });
  host.addEventListener('change', onChange, { signal });
  host.addEventListener('input', event => {
    if (event.target.matches('.club-search')) {
      const start = event.target.selectionStart;
      query = event.target.value;
      draw();
      const input = host.querySelector('.club-search');
      input.focus();
      input.setSelectionRange(start, start);
    }
  }, { signal });
  reload();
}

export function cleanup() {
  if (controller) controller.abort();
  controller = null;
  host = null;
}
