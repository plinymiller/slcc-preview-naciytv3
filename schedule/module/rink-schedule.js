/*!
 * <rink-schedule> drop-in scheduling module with a master schedule. B-Tuff R&D Prototype Lab.
 * INTERNAL PROTOTYPE v2. Fake data only. No backend: data lives in this browser (localStorage).
 * Embed: <script src="rink-schedule.js" defer></script> then <rink-schedule></rink-schedule>
 * Modes: mode="public" (default), mode="staff" (master schedule console, all signed-in roles), mode="board" (lobby iPad).
 *
 * Every read and write goes through ONE store. Every write goes through store.perform(actor, op, args),
 * which checks the actor's permissions, runs the clash check, and writes the audit log.
 */
(function () {
  'use strict';
  if (customElements.get('rink-schedule')) return;

  /* ---------- Roles and permissions. Rename or edit here; nothing else needs to change. ---------- */
  const CAPS = {
    viewAll: 'See the full schedule and contact details',
    viewOwn: 'See own program or team, with details',
    request: 'Request ice',
    requestChange: 'Ask to change, trade or release own ice (staff approve)',
    approve: 'Approve or decline requests and change requests',
    move: 'Move bookings and whole series',
    cancel: 'Cancel bookings',
    create: 'Add bookings directly',
    assignRooms: 'Assign locker rooms on any date',
    swapToday: 'Swap a locker room for a booking today',
    checkin: 'Check teams in today',
    board: 'Run the lobby locker board',
    blackouts: 'Block off ice or rooms',
    rates: 'Change rates and rental-type settings',
    users: 'Manage users and permissions',
    audit: 'See the audit log',
    undo: 'Undo a logged change'
  };
  const ROLES = {
    master: { label: 'Rink manager (master)', caps: Object.keys(CAPS) },
    scheduler: { label: 'Scheduler (staff)', caps: ['viewAll', 'request', 'approve', 'move', 'cancel', 'create', 'assignRooms', 'swapToday', 'checkin', 'board'] },
    frontdesk: { label: 'Front desk', caps: ['viewAll', 'checkin', 'swapToday', 'board'] },
    club: { label: 'Club coordinator', scope: 'program', caps: ['viewOwn', 'request', 'requestChange'] },
    coach: { label: 'Coach or renter', scope: 'team', caps: ['viewOwn', 'request', 'requestChange'] },
    display: { label: 'Lobby iPad', caps: ['board'] },
    public: { label: 'Public', caps: ['request'] }
  };

  /* ---------- Default config (Saranac Lake Civic Center example) ---------- */
  const DEFAULT_CONFIG = {
    facility: 'Saranac Lake Civic Center',
    address: '213 Ampersand Avenue, Saranac Lake, NY 12983',
    zoneLabel: 'ET',
    open: 6 * 60, close: 22 * 60, step: 15,
    lengths: [45, 60, 75, 90, 120],
    defaultLength: 60,
    sheet: { name: 'Main ice', halves: { '1a': 'Half 1a (north end)', '1b': 'Half 1b (south end)' } },
    buffers: { pre: 0, post: 15, postLabel: 'Ice resurface' },
    lockerRooms: ['Locker Room 1', 'Locker Room 2', 'Locker Room 3', 'Locker Room 4'],
    lockerWindow: { before: 30, after: 30 },
    gatheringRoom: { name: 'Community room', ratePerHour: 40 },
    renterTypes: [
      { id: 'youth', label: 'Youth or school team', full: 180, half: 100, booking: 'self' },
      { id: 'adult', label: 'Adult group or league', full: 220, half: 120, booking: 'self' },
      { id: 'private', label: 'Private party or event', full: 250, half: 140, booking: 'self' },
      { id: 'tournament', label: 'Tournament or showcase', full: 300, half: 160, booking: 'staff' }
    ],
    programs: ['Youth Hockey', 'High School', 'Figure Skating Club', 'Adult League', 'Rink programs'],
    blackoutReasons: ['Ice maintenance', 'Tournament', 'Rink event', 'Room out of service', 'Other'],
    ratesNote: 'Sample rates for this demo, not Civic Center prices. Locker rooms are included. No payment is taken here.',
    activities: ['Hockey practice', 'Hockey game', 'Figure skating', 'Stick and puck', 'Private skate or party', 'Other'],
    storageKey: 'rink-schedule-demo-v1',
    demoStaffCode: '246810',
    roles: ROLES, caps: CAPS
  };

  /* ---------- Small helpers ---------- */
  const pad = n => String(n).padStart(2, '0');
  const keyOf = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const dateOf = k => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const addDays = (k, n) => { const d = dateOf(k); d.setDate(d.getDate() + n); return keyOf(d); };
  const todayKey = () => keyOf(new Date());
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const dow = k => (dateOf(k).getDay() + 6) % 7; // 0 = Monday
  const mondayOf = k => addDays(k, -dow(k));
  const fmt = m => { const h = Math.floor(m / 60), mm = m % 60, ap = h >= 12 ? 'PM' : 'AM'; const h12 = ((h + 11) % 12) + 1; return h12 + ':' + pad(mm) + ' ' + ap; };
  const fmtShort = m => { const h = Math.floor(m / 60), mm = m % 60; const h12 = ((h + 11) % 12) + 1; return h12 + (mm ? ':' + pad(mm) : '') + (h >= 12 ? 'p' : 'a'); };
  const range = (a, b) => fmt(a) + '–' + fmt(b);
  const dayName = (k, style) => dateOf(k).toLocaleDateString('en-US', style || { weekday: 'long', month: 'short', day: 'numeric' });
  const shortDay = k => dayName(k, { weekday: 'short', month: 'short', day: 'numeric' });
  const money = n => '$' + Math.round(n).toLocaleString('en-US');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const overlap = (a, b) => a[0] < b[1] && b[0] < a[1];
  const uid = () => Math.random().toString(36).slice(2, 9);
  const clone = o => JSON.parse(JSON.stringify(o));
  const units = ice => !ice ? [] : ice === 'full' ? ['1a', '1b'] : [ice];
  const iceName = (cfg, ice) => !ice ? 'No ice' : ice === 'full' ? 'Full sheet' : cfg.sheet.halves[ice];
  const iceShort = ice => ice === 'full' ? 'Full' : 'Half ' + ice;
  const teamOf = label => label.replace(/ game$/, '');

  /* ---------- Conflict engine (the one clash check for every role) ---------- */
  const Engine = {
    iceOcc: (b, cfg) => b.kind === 'blackout' ? [b.start, b.end] : [b.start - cfg.buffers.pre, b.end + cfg.buffers.post],
    lockOcc: (b, cfg) => b.kind === 'blackout' ? [b.start, b.end] : [b.start - cfg.lockerWindow.before, b.end + cfg.lockerWindow.after],
    roomOcc(b) {
      if (!b.gathering) return null;
      const h = b.gathering.hours * 60;
      return b.gathering.when === 'before' ? [b.start - h, b.start] : b.gathering.when === 'during' ? [b.start, b.end] : [b.end, b.end + h];
    },
    live: b => b.status === 'approved' || b.status === 'requested',
    conflicts(c, list, cfg, ignore) {
      const out = [];
      for (const b of list) {
        if (b.id === c.id || (ignore && ignore.has(b.id)) || !Engine.live(b) || b.date !== c.date) continue;
        if (units(b.ice).some(u => units(c.ice).includes(u)) && overlap(Engine.iceOcc(c, cfg), Engine.iceOcc(b, cfg))) out.push({ type: 'ice', with: b });
        const shared = (c.lockers || []).filter(r => (b.lockers || []).includes(r));
        if (shared.length && overlap(Engine.lockOcc(c, cfg), Engine.lockOcc(b, cfg))) out.push({ type: 'locker', with: b, rooms: shared });
        const r1 = Engine.roomOcc(c), r2 = Engine.roomOcc(b);
        if (r1 && r2 && overlap(r1, r2)) out.push({ type: 'room', with: b });
      }
      return out;
    },
    usedLockers(c, list, cfg, ignore) {
      const used = new Map();
      for (const b of list) {
        if (b.id === c.id || (ignore && ignore.has(b.id)) || !Engine.live(b) || b.date !== c.date) continue;
        if (overlap(Engine.lockOcc(c, cfg), Engine.lockOcc(b, cfg))) (b.lockers || []).forEach(r => used.set(r, b));
      }
      return used;
    },
    freeLockers(c, list, cfg, ignore) {
      const used = Engine.usedLockers(c, list, cfg, ignore);
      return cfg.lockerRooms.map((_, i) => i).filter(i => !used.has(i));
    },
    lockerCapacity(c, list, cfg, ignore) {
      let free = Engine.freeLockers(c, list, cfg, ignore).length;
      for (const b of list) {
        if (b.id === c.id || (ignore && ignore.has(b.id)) || b.status !== 'requested' || b.date !== c.date) continue;
        if (!(b.lockers || []).length && overlap(Engine.lockOcc(c, cfg), Engine.lockOcc(b, cfg))) free -= b.lockersNeeded || 0;
      }
      return Math.max(0, free);
    },
    nearestOpen(c, list, cfg, ignore) {
      const len = c.end - c.start;
      for (let d = cfg.step; d <= cfg.close - cfg.open; d += cfg.step) {
        for (const s of [c.start + d, c.start - d]) {
          if (s < cfg.open || s + len > cfg.close) continue;
          const t = Object.assign({}, c, { start: s, end: s + len, lockers: [] });
          if (!Engine.conflicts(t, list, cfg, ignore).length && Engine.lockerCapacity(t, list, cfg, ignore) >= (c.lockersNeeded || 0)) return s;
        }
      }
      return null;
    },
    openWindows(date, ice, list, cfg, minLen) {
      const occ = list.filter(b => Engine.live(b) && b.date === date && units(b.ice).some(u => units(ice).includes(u)))
        .map(b => Engine.iceOcc(b, cfg)).sort((a, b) => a[0] - b[0]);
      const out = []; let cur = cfg.open;
      for (const o of occ) {
        const s = cur + cfg.buffers.pre, e = o[0] - cfg.buffers.post;
        if (e - s >= minLen) out.push([s, e]);
        cur = Math.max(cur, o[1]);
      }
      const s = cur + cfg.buffers.pre, e = cfg.close;
      if (e - s >= minLen) out.push([s, e]);
      return out;
    },
    who(b) { return b.kind === 'blackout' ? 'a block-off (' + b.label + ')' : b.status === 'requested' ? 'a pending request' : b.kind === 'private' ? 'a private rental' : (b.label || 'another booking'); },
    explain(cl, cfg) {
      const b = cl.with, who = Engine.who(b);
      if (cl.type === 'ice') {
        if (b.kind === 'blackout') return iceName(cfg, b.ice) + ' is blocked off ' + range(b.start, b.end) + ': ' + b.label + '.';
        return iceName(cfg, b.ice) + ' is taken ' + range(b.start, b.end) + ' by ' + who + ', plus ' + cfg.buffers.post + ' minutes of ' + cfg.buffers.postLabel.toLowerCase() + '.';
      }
      if (cl.type === 'locker') {
        const occ = Engine.lockOcc(b, cfg), rooms = cl.rooms.map(r => cfg.lockerRooms[r]).join(' and ');
        if (b.kind === 'blackout') return rooms + (cl.rooms.length > 1 ? ' are' : ' is') + ' out of service ' + range(occ[0], occ[1]) + ': ' + b.label + '.';
        return rooms + (cl.rooms.length > 1 ? ' are' : ' is') + ' taken ' + range(occ[0], occ[1]) + ' by ' + who + '.';
      }
      if (cl.type === 'capacity') return 'Not enough free locker rooms at that time.';
      return cfg.gatheringRoom.name + ' is taken at that time by ' + who + '.';
    }
  };

  /* ---------- Seed data: fake teams, fake adult contacts, fake users, no kids' names ---------- */
  function programOf(label) {
    if (/^(Youth Hockey|Girls Hockey)/.test(label)) return 'Youth Hockey';
    if (/^High School/.test(label)) return 'High School';
    if (/^Figure Skating/.test(label)) return 'Figure Skating Club';
    if (/^Adult/.test(label)) return 'Adult League';
    if (/^(Public Skate|Stick and Puck|Learn to Skate)/.test(label)) return 'Rink programs';
    return null;
  }
  function seedUsers() {
    const u = (id, name, role, extra) => Object.assign({ id, name, email: id.slice(2) + '@example.com', role, status: 'active', grants: [], revokes: [], program: null, team: null }, extra || {});
    return [
      u('u-master', 'Alex Rinkmanager (demo)', 'master'),
      u('u-sched', 'Sam Scheduler (demo)', 'scheduler'),
      u('u-desk', 'Jordan Deskworker (demo)', 'frontdesk'),
      u('u-desk2', 'Riley Parttime (demo)', 'frontdesk'),
      u('u-club', 'Casey Clubcoord (demo)', 'club', { program: 'Youth Hockey' }),
      u('u-skate', 'Morgan Skateclub (demo)', 'club', { program: 'Figure Skating Club' }),
      u('u-coach', 'Pat Coachdemo (demo)', 'coach', { program: 'Youth Hockey', team: 'Youth Hockey U12' }),
      u('u-ipad', 'Lobby iPad (demo device)', 'display')
    ];
  }
  function seed(cfg) {
    const T = (h, m) => h * 60 + (m || 0);
    const C = [
      ['Dana Sample', '518-555-0101'], ['Chris Example', '518-555-0102'], ['Morgan Placeholder', '518-555-0103'],
      ['Jamie Demo', '518-555-0104'], ['Taylor Fakename', '518-555-0105'], ['Robin Testcase', '518-555-0106'],
      ['Casey Mockup', '518-555-0107'], ['Rec Desk (staff)', '518-555-0100']
    ].map(([name, phone]) => ({ name, phone, email: name.split(' ')[0].toLowerCase() + '@example.com' }));
    const P = [
      [[0, 2, 4], T(6), T(6, 45), 'full', 'Figure Skating Club', 'program', 1, 'youth', 'Figure skating', 0],
      [[1, 3], T(11, 30), T(12, 45), 'full', 'Public Skate', 'public', 0, 'youth', 'Other', 7],
      [[0, 2], T(15, 30), T(16, 30), '1a', 'Youth Hockey U8', 'team', 1, 'youth', 'Hockey practice', 1],
      [[0, 2], T(15, 30), T(16, 30), '1b', 'Youth Hockey U10', 'team', 1, 'youth', 'Hockey practice', 1],
      [[1, 3], T(15, 30), T(16, 30), 'full', 'Youth Hockey U12', 'team', 1, 'youth', 'Hockey practice', 1],
      [[0, 1, 2, 3], T(16, 45), T(18), 'full', 'High School Varsity', 'team', 1, 'youth', 'Hockey practice', 2],
      [[0, 2], T(18, 15), T(19, 15), 'full', 'Youth Hockey U14', 'team', 1, 'youth', 'Hockey practice', 1],
      [[1, 3], T(18, 15), T(19, 15), 'full', 'Girls Hockey U14', 'team', 1, 'youth', 'Hockey practice', 1],
      [[1], T(20), T(21, 15), 'full', 'Adult League: Blue vs Gold', 'team', 2, 'adult', 'Hockey game', 3],
      [[3], T(20), T(21, 15), 'full', 'Adult League: Red vs Green', 'team', 2, 'adult', 'Hockey game', 3],
      [[4], T(15, 30), T(16, 30), 'full', 'Stick and Puck', 'public', 0, 'youth', 'Stick and puck', 7],
      [[4], T(19), T(21), 'full', 'High School Varsity game', 'team', 2, 'youth', 'Hockey game', 2],
      [[5], T(7), T(7, 45), 'full', 'Learn to Skate', 'program', 0, 'youth', 'Other', 7],
      [[5], T(8), T(9, 15), 'full', 'Youth Hockey U10 game', 'team', 2, 'youth', 'Hockey game', 1],
      [[5], T(9, 30), T(10, 45), 'full', 'Youth Hockey U12 game', 'team', 2, 'youth', 'Hockey game', 1],
      [[5], T(13), T(14, 45), 'full', 'Public Skate', 'public', 0, 'youth', 'Other', 7],
      [[5], T(15), T(16), 'full', 'Stick and Puck', 'public', 0, 'youth', 'Stick and puck', 7],
      [[5], T(19), T(21), 'full', 'High School Varsity game', 'team', 2, 'youth', 'Hockey game', 2],
      [[6], T(9), T(10, 15), 'full', 'Youth Hockey U14 game', 'team', 2, 'youth', 'Hockey game', 1],
      [[6], T(12), T(13, 45), 'full', 'Public Skate', 'public', 0, 'youth', 'Other', 7],
      [[6], T(17), T(18, 15), 'full', 'Adult Rec League', 'team', 2, 'adult', 'Hockey game', 5]
    ];
    const mon = mondayOf(todayKey());
    const bookings = []; let n = 1000;
    for (let w = 0; w < 14; w++) {
      for (const p of P) {
        const [days, start, end, ice, label, kind, need, rt, act, ci] = p;
        for (const d of days) {
          const sid = 's-' + label.replace(/\W+/g, '').toLowerCase() + '-' + d;
          bookings.push({ id: 'b' + (n++), seriesId: sid, date: addDays(mon, w * 7 + d), start, end, ice, label, kind, status: 'approved',
            program: programOf(label), team: teamOf(label), lockersNeeded: need, lockers: [], renterType: rt, activity: act,
            skaters: kind === 'public' ? null : 18, gathering: null, contact: C[ci], notes: '', source: 'seed' });
        }
      }
    }
    bookings.push({ id: 'b' + (n++), seriesId: 'r-mensrec', date: addDays(mon, 2), start: T(20), end: T(21), ice: 'full', label: "Men's Rec Skate",
      kind: 'team', status: 'requested', program: null, team: "Men's Rec Skate", lockersNeeded: 1, lockers: [], renterType: 'adult', activity: 'Hockey practice', skaters: 14, gathering: null,
      contact: C[3], notes: 'First time renting. Flexible by 30 minutes.', source: 'request', ref: 'R-2101' });
    bookings.push({ id: 'b' + (n++), seriesId: 'r-party', date: addDays(mon, 5), start: T(11, 15), end: T(12, 15), ice: '1b', label: 'Birthday skate',
      kind: 'private', status: 'requested', program: null, team: 'Birthday skate', lockersNeeded: 0, lockers: [], renterType: 'private', activity: 'Private skate or party', skaters: 20,
      gathering: { when: 'after', hours: 1 }, contact: C[4], notes: '', source: 'request', ref: 'R-2102' });
    // Sample block-offs: ice maintenance (Thursday) and a locker room out of service (Friday).
    const nobody = { name: '', phone: '', email: '' };
    bookings.push({ id: 'b' + (n++), seriesId: 'x-maint', date: addDays(mon, 3), start: T(13), end: T(15), ice: 'full', label: 'Ice maintenance', kind: 'blackout', status: 'approved',
      program: null, team: null, lockersNeeded: 0, lockers: [], contact: nobody, notes: 'Ice plant service (sample)', source: 'seed' });
    bookings.push({ id: 'b' + (n++), seriesId: 'x-lr4', date: addDays(mon, 4), start: T(6), end: T(22), ice: null, label: 'Room out of service', kind: 'blackout', status: 'approved',
      program: null, team: null, lockersNeeded: 0, lockers: [3], contact: nobody, notes: 'Drain repair (sample)', source: 'seed' });
    bookings.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start);
    for (const b of bookings) {
      if (b.status !== 'approved' || !b.lockersNeeded || b.kind === 'blackout') continue;
      b.lockers = Engine.freeLockers(b, bookings, cfg).slice(0, b.lockersNeeded);
    }
    return { version: 4, bookings, outbox: [], push: [], audit: [], changes: [], users: seedUsers(), settings: { renterTypes: clone(cfg.renterTypes), roomRate: cfg.gatheringRoom.ratePerHour }, nextRef: 2103 };
  }

  /* ---------- Store: the master schedule. One store, one clash check, one audit log. ---------- */
  const PUBLIC_ACTOR = { id: 'public', name: 'Public visitor', role: 'public', status: 'active', grants: [], revokes: [] };
  const stores = {};
  class Store {
    constructor(cfg) {
      this.cfg = cfg; this.key = cfg.storageKey; this.subs = new Set(); this.load();
      window.addEventListener('storage', e => { if (e.key === this.key) { this.load(); this.emit(); } });
      try { this.bc = new BroadcastChannel('rink-schedule:' + this.key); this.bc.onmessage = () => { this.load(); this.emit(); }; } catch (e) { this.bc = null; }
    }
    static for(cfg) { return stores[cfg.storageKey] || (stores[cfg.storageKey] = new Store(cfg)); }
    load() {
      let d = null; try { d = JSON.parse(localStorage.getItem(this.key)); } catch (e) { d = null; }
      if (!d || d.version !== 4 || d.seedWeek !== mondayOf(todayKey())) { d = seed(this.cfg); d.seedWeek = mondayOf(todayKey()); this.data = d; this.persist(); }
      else this.data = d;
    }
    persist() { try { localStorage.setItem(this.key, JSON.stringify(this.data)); } catch (e) { /* storage blocked: keep in memory */ } }
    commit() { this.persist(); this.emit(); if (this.bc) this.bc.postMessage('changed'); }
    emit() { this.subs.forEach(f => f()); }
    get all() { return this.data.bookings; }
    byId(id) { return this.all.find(b => b.id === id); }
    series(sid) { return this.all.filter(b => b.seriesId === sid); }
    get settings() { return this.data.settings; }
    renterTypes() { return this.data.settings.renterTypes; }
    rt(id) { const l = this.renterTypes(); return l.find(r => r.id === id) || l[0]; }

    /* ----- Who can do what. Read fresh on every action, so changes apply at once. ----- */
    user(id) { if (!id || id === 'public') return PUBLIC_ACTOR; return this.data.users.find(u => u.id === id) || null; }
    caps(id) {
      const u = this.user(id); if (!u || u.status !== 'active') return new Set();
      const role = this.cfg.roles[u.role]; if (!role) return new Set();
      const s = new Set(role.caps); (u.grants || []).forEach(c => s.add(c)); (u.revokes || []).forEach(c => s.delete(c));
      return s;
    }
    can(id, cap) { return this.caps(id).has(cap); }
    /** Is this booking inside the actor's own program or team? */
    mine(id, b) {
      const u = this.user(id); if (!u || !b) return false;
      const role = this.cfg.roles[u.role] || {};
      if (role.scope === 'program') return !!u.program && b.program === u.program;
      if (role.scope === 'team') return !!u.team && b.team === u.team;
      return false;
    }
    sees(id, b) { return this.can(id, 'viewAll') || (this.can(id, 'viewOwn') && this.mine(id, b)); }
    /** The schedule as this actor may see it. Contact details and notes are removed unless allowed. */
    bookingsFor(id) {
      return this.all.map(b => {
        if (this.sees(id, b)) return b;
        const p = Object.assign({}, b, { contact: { name: '', phone: '', email: '' }, notes: '', ref: undefined, declineReason: undefined, skaters: null, private: true });
        if (b.kind === 'private') { p.label = 'Private rental'; p.team = null; }
        if (b.status === 'requested') { p.label = 'Requested'; p.team = null; }
        if (b.kind === 'blackout') p.label = b.label;
        return p;
      });
    }

    /* ----- Clash check (the only one) ----- */
    check(items, ignore) {
      const list = this.all.filter(b => !(ignore && ignore.has(b.id))); const problems = [];
      for (const c of items) {
        const cl = Engine.conflicts(c, list, this.cfg);
        if (c.status === 'requested' && !(c.lockers || []).length && Engine.lockerCapacity(c, list, this.cfg) < (c.lockersNeeded || 0)) cl.push({ type: 'capacity', with: c });
        if (c.kind !== 'blackout' && c.ice && (c.start < this.cfg.open || c.end > this.cfg.close)) cl.push({ type: 'hours', with: c });
        if (cl.length) problems.push({ item: c, clashes: cl }); else list.push(c);
      }
      return problems;
    }
    allocate(b, preferred, need, list, ignore) {
      const free = Engine.freeLockers(b, list, this.cfg, ignore);
      const pick = (preferred || []).filter(r => free.includes(r)).slice(0, need);
      for (const r of free) { if (pick.length >= need) break; if (!pick.includes(r)) pick.push(r); }
      return pick.length >= need ? pick.sort() : null;
    }
    relocate(b, patch, list, ignore) {
      const nb = Object.assign({}, b, patch);
      const need = (b.lockers || []).length;
      if (need && b.kind !== 'blackout') { const pick = this.allocate(nb, b.lockers, need, list, ignore); if (!pick) return { nb, fail: 'not enough free locker rooms ' + range(...Engine.lockOcc(nb, this.cfg)) }; nb.lockers = pick; }
      return { nb };
    }
    explainAll(problems) { return problems.map(p => p.clashes.map(x => x.type === 'hours' ? 'The rink is open ' + range(this.cfg.open, this.cfg.close) + '.' : Engine.explain(x, this.cfg)).join(' ')).join(' '); }

    /* ----- Audit log, notices and the companion-app stub ----- */
    log(actorId, op, result, summary, extra) {
      const u = this.user(actorId) || { id: actorId, name: 'Unknown user', role: '?' };
      const e = Object.assign({ id: 'a' + uid(), at: new Date().toISOString(), who: u.id, whoName: u.name, role: u.role, op, result, summary }, extra || {});
      this.data.audit.unshift(e); if (this.data.audit.length > 500) this.data.audit.length = 500;
      return e;
    }
    note(entry) { this.data.outbox.unshift(Object.assign({ at: new Date().toISOString() }, entry)); }
    pushStub(audience, text) { this.data.push.unshift({ at: new Date().toISOString(), audience, text, sent: false }); if (this.data.push.length > 100) this.data.push.length = 100; }
    snap(ids) { return { bookings: ids.map(id => this.byId(id)).filter(Boolean).map(clone) }; }

    /**
     * The single way to change the schedule. Checks permission, then the clash check, then commits and logs.
     * Returns { ok, refused?, blocked?, reason?, problems?, ... }.
     */
    perform(actorId, op, args) {
      args = args || {};
      const fn = OPS[op];
      const refuse = (reason) => { this.log(actorId, op, 'refused', OP_LABEL[op] || op, { reason }); this.persist(); this.emit(); if (this.bc) this.bc.postMessage('changed'); return { ok: false, refused: true, reason }; };
      if (!fn) return refuse('Unknown action.');
      const u = this.user(actorId);
      if (!u) return refuse('Unknown user.');
      if (u.status !== 'active') return refuse('This account is ' + (u.status === 'invited' ? 'not active yet' : 'switched off') + '.');
      let r;
      try { r = fn.call(this, actorId, args, refuse); } catch (e) { return refuse('Error: ' + e.message); }
      return r;
    }
    /** Shared ending for a successful change. */
    done(actorId, op, summary, before, after, extra) {
      const e = this.log(actorId, op, 'ok', summary, Object.assign({ before, after }, extra || {}));
      this.commit(); return Object.assign({ ok: true, entry: e }, extra || {});
    }
    blocked(actorId, op, problems, summaryText) {
      const reason = summaryText || this.explainAll(problems);
      this.log(actorId, op, 'blocked', OP_LABEL[op] || op, { reason }); this.persist(); this.emit(); if (this.bc) this.bc.postMessage('changed');
      return { ok: false, blocked: true, problems, reason };
    }
    /** Replace or insert bookings, all-or-nothing, through the clash check. */
    apply(edited, removeIds) {
      const ignore = new Set(edited.map(b => b.id).concat(removeIds || []));
      const problems = this.check(edited.filter(b => Engine.live(b)), ignore);
      if (problems.length) return { ok: false, problems };
      (removeIds || []).forEach(id => { const i = this.all.findIndex(b => b.id === id); if (i >= 0) this.all.splice(i, 1); });
      edited.forEach(e => { const i = this.all.findIndex(b => b.id === e.id); if (i >= 0) this.all[i] = e; else this.all.push(e); });
      return { ok: true };
    }
    reset() { this.data = seed(this.cfg); this.data.seedWeek = mondayOf(todayKey()); this.commit(); }
  }

  const OP_LABEL = {
    request: 'Request ice', create: 'Add booking', approve: 'Approve request', decline: 'Decline request', move: 'Move booking', shiftSeries: 'Move series',
    shiftMany: 'Bulk move', cancel: 'Cancel booking', setRooms: 'Change locker rooms', checkin: 'Check in', addBlackout: 'Add block-off', removeBlackout: 'Remove block-off',
    requestChange: 'Ask for a change', decideChange: 'Decide change request', setRates: 'Change rates and settings', inviteUser: 'Invite user', setUser: 'Change user',
    undo: 'Undo', reset: 'Reset demo data'
  };
  const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
  const needCap = (st, a, cap, refuse, why) => st.can(a, cap) ? null : refuse(why || ('Your role cannot ' + CAPS[cap].toLowerCase() + '.'));
  const OPS = {
    request(a, { items }, refuse) {
      const r = needCap(this, a, 'request', refuse); if (r) return r;
      if (!items || !items.length) return refuse('Nothing to request.');
      for (const it of items) {
        const t = this.rt(it.renterType);
        if (t.booking === 'staff' && !this.can(a, 'create')) return refuse(t.label + ' is booked by staff only. Call the rink office.');
      }
      const u = this.user(a), role = this.cfg.roles[u.role] || {};
      const list = items.map(it => {
        const b = Object.assign({}, it, { status: 'requested', lockers: [], requestedBy: a });
        if (role.scope === 'program') { b.program = u.program; b.team = b.team || b.label; }
        else if (role.scope === 'team') { b.program = u.program; b.team = u.team; b.label = u.team; }
        else { b.program = b.program || null; b.team = b.team || b.label; }
        return b;
      });
      const problems = this.check(list);
      if (problems.length) return this.blocked(a, 'request', problems);
      list.forEach(b => this.all.push(b));
      this.pushStub('Rink staff', 'New request ' + (list[0].ref || '') + ': ' + plural(list.length, 'date') + ' from ' + shortDay(list[0].date) + '.');
      return this.done(a, 'request', 'Requested ' + list[0].label + ' (' + plural(list.length, 'date') + ') ' + (list[0].ref || ''), { bookings: [] }, { bookings: clone(list) });
    },
    create(a, { items }, refuse) {
      const r = needCap(this, a, 'create', refuse); if (r) return r;
      const list = items.map(it => Object.assign({ status: 'approved', program: null, team: it.label, source: 'staff' }, it, { createdBy: a }));
      if (list.some(b => b.kind === 'blackout')) return refuse('Use Block-offs to block time.');
      const problems = this.check(list);
      if (problems.length) return this.blocked(a, 'create', problems);
      list.forEach(b => this.all.push(b));
      this.pushStub(list[0].team || list[0].label, 'New ice time: ' + shortDay(list[0].date) + ' ' + range(list[0].start, list[0].end) + (list.length > 1 ? ' and ' + plural(list.length - 1, 'more date') : '') + '.');
      return this.done(a, 'create', 'Added ' + list[0].label + ' (' + plural(list.length, 'date') + ')', { bookings: [] }, { bookings: clone(list) });
    },
    approve(a, { seriesId, ids, rooms }, refuse) {
      const r = needCap(this, a, 'approve', refuse); if (r) return r;
      const g = (ids ? ids.map(id => this.byId(id)) : this.series(seriesId)).filter(b => b && b.status === 'requested');
      if (!g.length) return refuse('No waiting request found.');
      const list = this.all.filter(b => !g.includes(b)), edited = [], fails = [];
      for (const b of g) {
        const want = rooms || [], need = rooms ? rooms.length : b.lockersNeeded || 0;
        const pick = this.allocate(b, want, need, list);
        if (!pick) { const o = Engine.lockOcc(b, this.cfg); fails.push(shortDay(b.date) + ': not enough free locker rooms ' + range(o[0], o[1]) + '.'); continue; }
        const nb = Object.assign({}, b, { status: 'approved', lockers: pick, lockersNeeded: pick.length, approvedBy: a }); edited.push(nb); list.push(nb);
      }
      if (fails.length) return this.blocked(a, 'approve', [], 'Nothing was approved. ' + fails.join(' '));
      const before = this.snap(g.map(b => b.id));
      const res = this.apply(edited); if (!res.ok) return this.blocked(a, 'approve', res.problems);
      const b = edited[0], roomsTxt = b.lockers.map(i => this.cfg.lockerRooms[i]).join(' and ') || 'no locker room';
      this.note({ to: b.contact.email || b.contact.phone, subject: 'Approved: ' + b.label, text: plural(edited.length, 'date') + ' from ' + dayName(b.date) + ', ' + range(b.start, b.end) + '. Your room: ' + roomsTxt + '.' });
      this.pushStub(b.team || b.label, 'Approved: ' + shortDay(b.date) + ' ' + range(b.start, b.end) + '. Room: ' + roomsTxt + '.');
      return this.done(a, 'approve', 'Approved ' + b.label + ' (' + plural(edited.length, 'date') + '), rooms: ' + roomsTxt, before, this.snap(edited.map(x => x.id)), { count: edited.length, roomsTxt, label: b.label });
    },
    decline(a, { seriesId, ids, reason }, refuse) {
      const r = needCap(this, a, 'approve', refuse); if (r) return r;
      if (!reason || !reason.trim()) return refuse('A reason is required.');
      const g = (ids ? ids.map(id => this.byId(id)) : this.series(seriesId)).filter(b => b && b.status === 'requested');
      if (!g.length) return refuse('No waiting request found.');
      const before = this.snap(g.map(b => b.id));
      g.forEach(b => { b.status = 'declined'; b.declineReason = reason.trim(); });
      this.note({ to: g[0].contact.email || g[0].contact.phone, subject: 'Not approved: ' + g[0].label, text: 'Reason: ' + reason.trim() + ' The time is open again for anyone to request.' });
      return this.done(a, 'decline', 'Declined ' + g[0].label + ': ' + reason.trim(), before, this.snap(g.map(b => b.id)), { label: g[0].label });
    },
    move(a, { id, patch }, refuse) {
      const r = needCap(this, a, 'move', refuse); if (r) return r;
      const b = this.byId(id); if (!b || !Engine.live(b)) return refuse('Booking not found.');
      if (b.kind === 'blackout' && !this.can(a, 'blackouts')) return refuse('Only the manager can change block-offs.');
      const { nb, fail } = this.relocate(b, patch, this.all, new Set([b.id]));
      if (fail) return this.blocked(a, 'move', [], 'Not moved. ' + fail + '.');
      const before = this.snap([id]);
      const res = this.apply([nb]); if (!res.ok) return this.blocked(a, 'move', res.problems);
      if (b.status === 'approved' && b.kind !== 'blackout') {
        this.note({ to: b.contact.email || b.contact.phone || 'renter', subject: 'Time changed: ' + b.label, text: 'Now ' + dayName(nb.date) + ', ' + range(nb.start, nb.end) + ', ' + iceName(this.cfg, nb.ice) + '.' });
        this.pushStub(b.team || b.label, 'Time changed: now ' + shortDay(nb.date) + ' ' + range(nb.start, nb.end) + '.');
      }
      return this.done(a, 'move', 'Moved ' + b.label + ' from ' + shortDay(b.date) + ' ' + range(b.start, b.end) + ' to ' + shortDay(nb.date) + ' ' + range(nb.start, nb.end) + ', ' + iceName(this.cfg, nb.ice), before, this.snap([id]), { nb, roomChanged: (b.lockers || []).join() !== (nb.lockers || []).join() });
    },
    shiftSeries(a, { seriesId, delta, onlyClear }, refuse) {
      const ser = this.series(seriesId).filter(x => Engine.live(x) && x.date >= todayKey());
      return OPS.shiftMany.call(this, a, { ids: ser.map(b => b.id), delta, onlyClear, op: 'shiftSeries' }, refuse);
    },
    shiftMany(a, { ids, delta, onlyClear, op }, refuse) {
      op = op || 'shiftMany';
      const r = needCap(this, a, 'move', refuse); if (r) return r;
      const ser = ids.map(id => this.byId(id)).filter(b => b && Engine.live(b));
      if (!ser.length) return refuse('Nothing selected.');
      if (ser.some(b => b.kind === 'blackout') && !this.can(a, 'blackouts')) return refuse('Only the manager can change block-offs.');
      const ignore = new Set(ser.map(x => x.id)), list = this.all.filter(x => !ignore.has(x.id)), edited = [], fails = [];
      for (const b of ser) {
        const rr = this.relocate(b, { start: b.start + delta, end: b.end + delta }, list, ignore);
        let why = rr.fail || '';
        if (!why) { const cl = Engine.conflicts(rr.nb, list, this.cfg); if (cl.length) why = Engine.explain(cl[0], this.cfg); else if (rr.nb.start < this.cfg.open || rr.nb.end > this.cfg.close) why = 'outside rink hours'; }
        if (why) fails.push({ b, why }); else { edited.push(rr.nb); list.push(rr.nb); }
      }
      if (fails.length && !onlyClear) {
        this.log(a, op, 'blocked', OP_LABEL[op], { reason: fails.length + ' of ' + ser.length + ' dates would clash. ' + fails[0].why }); this.persist();
        return { ok: false, blocked: true, fails: fails.map(f => ({ id: f.b.id, date: f.b.date, why: f.why })), clear: edited.length, total: ser.length };
      }
      if (!edited.length) return this.blocked(a, op, [], 'Nothing could move.');
      const before = this.snap(edited.map(b => b.id));
      const res = this.apply(edited); if (!res.ok) return this.blocked(a, op, res.problems);
      const first = ser[0], when = delta > 0 ? delta + ' minutes later' : -delta + ' minutes earlier';
      this.note({ to: first.contact.email || first.contact.phone || 'renter', subject: 'Series moved: ' + first.label, text: plural(edited.length, 'date') + ' moved ' + when + '.' });
      this.pushStub(first.team || first.label, plural(edited.length, 'ice time') + ' moved ' + when + '.');
      return this.done(a, op, 'Moved ' + plural(edited.length, 'date') + ' of ' + first.label + ' ' + when, before, this.snap(edited.map(b => b.id)), { count: edited.length, skipped: fails.length, label: first.label });
    },
    cancel(a, { ids }, refuse) {
      const r = needCap(this, a, 'cancel', refuse); if (r) return r;
      const g = ids.map(id => this.byId(id)).filter(b => b && Engine.live(b));
      if (!g.length) return refuse('Nothing to cancel.');
      if (g.some(b => b.kind === 'blackout')) return refuse('Remove block-offs from the Block-offs tab.');
      const before = this.snap(g.map(b => b.id));
      g.forEach(b => { b.status = 'cancelled'; b.cancelledBy = a; });
      this.note({ to: g[0].contact.email || g[0].contact.phone || 'renter', subject: 'Cancelled: ' + g[0].label, text: plural(g.length, 'date') + ' cancelled by the rink.' });
      this.pushStub(g[0].team || g[0].label, plural(g.length, 'ice time') + ' cancelled.');
      return this.done(a, 'cancel', 'Cancelled ' + g[0].label + ' (' + plural(g.length, 'date') + ')', before, this.snap(g.map(b => b.id)), { label: g[0].label, count: g.length });
    },
    setRooms(a, { id, rooms }, refuse) {
      const b = this.byId(id); if (!b || b.status !== 'approved' || b.kind === 'blackout') return refuse('Booking not found.');
      const today = b.date === todayKey();
      if (!this.can(a, 'assignRooms')) {
        if (!this.can(a, 'swapToday')) return refuse('Your role cannot change locker rooms.');
        if (!today) return refuse('Front desk can swap locker rooms for today only. Ask a scheduler for other dates.');
      }
      const nb = Object.assign({}, b, { lockers: rooms.slice().sort(), lockersNeeded: rooms.length });
      const before = this.snap([id]);
      const res = this.apply([nb]); if (!res.ok) return this.blocked(a, 'setRooms', res.problems);
      const txt = rooms.length ? rooms.map(i => this.cfg.lockerRooms[i]).join(', ') : 'no locker room';
      this.pushStub(b.team || b.label, 'Locker room for ' + shortDay(b.date) + ' ' + fmt(b.start) + ': ' + txt + '.');
      return this.done(a, 'setRooms', (today && !this.can(a, 'assignRooms') ? 'Same-day swap: ' : '') + b.label + ' ' + shortDay(b.date) + ' now has ' + txt, before, this.snap([id]), { txt, label: b.label });
    },
    checkin(a, { id }, refuse) {
      const r = needCap(this, a, 'checkin', refuse); if (r) return r;
      const b = this.byId(id); if (!b || b.status !== 'approved' || b.kind === 'blackout') return refuse('Booking not found.');
      if (b.date !== todayKey()) return refuse('Check-in is for today only.');
      const before = this.snap([id]); b.checkedIn = new Date().toISOString(); b.checkedInBy = a;
      return this.done(a, 'checkin', 'Checked in ' + b.label + ' (' + fmt(b.start) + ')', before, this.snap([id]));
    },
    addBlackout(a, { date, start, end, ice, lockers, label, notes, repeatWeeks }, refuse) {
      const r = needCap(this, a, 'blackouts', refuse); if (r) return r;
      if (!date || !(end > start)) return refuse('Pick a date and a time range.');
      if (!ice && !(lockers || []).length) return refuse('Pick ice or at least one room.');
      const sid = 'x-' + uid(), n = Math.max(1, Math.min(20, repeatWeeks || 1));
      const items = []; for (let i = 0; i < n; i++) items.push({ id: 'b' + uid(), seriesId: sid, date: addDays(date, i * 7), start, end, ice: ice || null, label: label || 'Closed', kind: 'blackout', status: 'approved', program: null, team: null, lockersNeeded: 0, lockers: (lockers || []).slice(), contact: { name: '', phone: '', email: '' }, notes: notes || '', source: 'staff' });
      const problems = this.check(items);
      if (problems.length) return this.blocked(a, 'addBlackout', problems, 'Not blocked. Move or cancel what is booked first. ' + this.explainAll(problems));
      items.forEach(b => this.all.push(b));
      return this.done(a, 'addBlackout', 'Blocked off ' + (ice ? iceName(this.cfg, ice) : '') + ((lockers || []).length ? (ice ? ' and ' : '') + lockers.map(i => this.cfg.lockerRooms[i]).join(', ') : '') + ', ' + shortDay(date) + ' ' + range(start, end) + (n > 1 ? ' (' + n + ' weeks)' : '') + ': ' + (label || 'Closed'), { bookings: [] }, { bookings: clone(items) });
    },
    removeBlackout(a, { id }, refuse) {
      const r = needCap(this, a, 'blackouts', refuse); if (r) return r;
      const b = this.byId(id); if (!b || b.kind !== 'blackout') return refuse('Block-off not found.');
      const before = this.snap([id]); b.status = 'cancelled';
      return this.done(a, 'removeBlackout', 'Removed block-off ' + b.label + ', ' + shortDay(b.date), before, this.snap([id]));
    },
    requestChange(a, { id, type, patch, withId, note }, refuse) {
      const r = needCap(this, a, 'requestChange', refuse); if (r) return r;
      const b = this.byId(id); if (!b || !Engine.live(b)) return refuse('Booking not found.');
      if (!this.mine(a, b)) return refuse('You can only ask about your own ' + (this.cfg.roles[this.user(a).role].scope === 'team' ? 'team' : 'program') + "'s ice.");
      if (type === 'trade') {
        const o = this.byId(withId); if (!o || !Engine.live(o)) return refuse('Pick the ice time to trade with.');
        if (!this.mine(a, o)) return refuse('Trades are only within your own program.');
      }
      if (!['move', 'release', 'trade'].includes(type)) return refuse('Unknown change.');
      const ch = { id: 'c' + uid(), at: new Date().toISOString(), by: a, type, bookingId: id, patch: patch || null, withId: withId || null, note: note || '', status: 'pending' };
      this.data.changes.unshift(ch);
      this.pushStub('Rink staff', 'Change request from ' + this.user(a).name + ': ' + type + ' ' + b.label + '.');
      return this.done(a, 'requestChange', 'Asked to ' + type + ' ' + b.label + ' ' + shortDay(b.date) + ' ' + range(b.start, b.end) + '. Waiting for staff.', { changes: [] }, { changes: [clone(ch)] }, { change: ch });
    },
    decideChange(a, { changeId, approve, reason }, refuse) {
      const r = needCap(this, a, 'approve', refuse); if (r) return r;
      const ch = this.data.changes.find(c => c.id === changeId); if (!ch || ch.status !== 'pending') return refuse('Change request not found.');
      const b = this.byId(ch.bookingId); if (!b) return refuse('Booking not found.');
      const chBefore = clone(ch);
      if (!approve) {
        ch.status = 'declined'; ch.reason = reason || ''; ch.decidedBy = a;
        return this.done(a, 'decideChange', 'Declined change request: ' + ch.type + ' ' + b.label, { changes: [chBefore] }, { changes: [clone(ch)] });
      }
      let edited = [];
      if (ch.type === 'release') edited = [Object.assign({}, b, { status: 'cancelled' })];
      else if (ch.type === 'move') { const rr = this.relocate(b, ch.patch, this.all, new Set([b.id])); if (rr.fail) return this.blocked(a, 'decideChange', [], 'Not approved. ' + rr.fail + '.'); edited = [rr.nb]; }
      else if (ch.type === 'trade') {
        const o = this.byId(ch.withId); if (!o) return refuse('Trade partner not found.');
        const slot = x => ({ date: x.date, start: x.start, end: x.end, ice: x.ice });
        const ignore = new Set([b.id, o.id]), list = this.all.filter(x => !ignore.has(x.id));
        const r1 = this.relocate(b, slot(o), list, ignore); if (r1.fail) return this.blocked(a, 'decideChange', [], 'Not approved. ' + r1.fail + '.');
        const r2 = this.relocate(o, slot(b), list.concat([r1.nb]), ignore); if (r2.fail) return this.blocked(a, 'decideChange', [], 'Not approved. ' + r2.fail + '.');
        edited = [r1.nb, r2.nb];
      }
      const before = this.snap(edited.map(x => x.id)); before.changes = [chBefore];
      const res = this.apply(edited); if (!res.ok) return this.blocked(a, 'decideChange', res.problems);
      ch.status = 'approved'; ch.decidedBy = a;
      const after = this.snap(edited.map(x => x.id)); after.changes = [clone(ch)];
      this.pushStub(b.team || b.label, 'Change approved: ' + ch.type + ' ' + shortDay(b.date) + '.');
      return this.done(a, 'decideChange', 'Approved change request: ' + ch.type + ' ' + b.label + ' ' + shortDay(b.date), before, after);
    },
    setRates(a, { renterTypes, roomRate }, refuse) {
      const r = needCap(this, a, 'rates', refuse); if (r) return r;
      const before = { settings: clone(this.settings) };
      if (renterTypes) renterTypes.forEach(p => { const t = this.settings.renterTypes.find(x => x.id === p.id); if (t) { if (p.full != null) t.full = Math.max(0, +p.full); if (p.half != null) t.half = Math.max(0, +p.half); if (p.booking) t.booking = p.booking === 'staff' ? 'staff' : 'self'; } });
      if (roomRate != null) this.settings.roomRate = Math.max(0, +roomRate);
      return this.done(a, 'setRates', 'Changed rates and rental-type settings', before, { settings: clone(this.settings) });
    },
    inviteUser(a, { name, email, role, program, team }, refuse) {
      const r = needCap(this, a, 'users', refuse); if (r) return r;
      if (!name || !this.cfg.roles[role]) return refuse('Add a name and pick a role.');
      if (!/\(demo\)$/.test(name)) name = name + ' (demo)';
      const u = { id: 'u-' + uid(), name, email: email || '', role, status: 'invited', grants: [], revokes: [], program: program || null, team: team || null };
      this.data.users.push(u);
      return this.done(a, 'inviteUser', 'Invited ' + name + ' as ' + this.cfg.roles[role].label + ' (demo, nothing sent)', { users: [] }, { users: [clone(u)] });
    },
    setUser(a, { userId, patch }, refuse) {
      const r = needCap(this, a, 'users', refuse); if (r) return r;
      const u = this.data.users.find(x => x.id === userId); if (!u) return refuse('User not found.');
      const nu = Object.assign({}, u, patch);
      if (patch.role && !this.cfg.roles[patch.role]) return refuse('Unknown role.');
      nu.grants = [...new Set(nu.grants || [])].filter(c => CAPS[c]); nu.revokes = [...new Set(nu.revokes || [])].filter(c => CAPS[c]);
      if (userId === a) {
        const test = Object.assign({}, nu); const role = this.cfg.roles[test.role]; const s = new Set(role ? role.caps : []);
        test.grants.forEach(c => s.add(c)); test.revokes.forEach(c => s.delete(c));
        if (test.status !== 'active' || !s.has('users')) return refuse("You can't remove your own manager rights. Ask another manager.");
      }
      const before = { users: [clone(u)] };
      Object.assign(u, nu);
      const what = Object.keys(patch).map(k => k === 'grants' || k === 'revokes' ? 'permissions' : k).filter((v, i, s) => s.indexOf(v) === i).join(', ');
      return this.done(a, 'setUser', 'Changed ' + u.name + ': ' + what, before, { users: [clone(u)] });
    },
    toggleCap(a, { userId, cap, on }, refuse) {
      const u = this.data.users.find(x => x.id === userId); if (!u) return refuse('User not found.');
      if (!CAPS[cap]) return refuse('Unknown permission.');
      const base = new Set((this.cfg.roles[u.role] || { caps: [] }).caps);
      let grants = (u.grants || []).filter(c => c !== cap), revokes = (u.revokes || []).filter(c => c !== cap);
      if (on && !base.has(cap)) grants.push(cap);
      if (!on && base.has(cap)) revokes.push(cap);
      return OPS.setUser.call(this, a, { userId, patch: { grants, revokes } }, refuse);
    },
    undo(a, { entryId }, refuse) {
      const r = needCap(this, a, 'undo', refuse); if (r) return r;
      const e = this.data.audit.find(x => x.id === entryId);
      if (!e || e.result !== 'ok' || !e.before) return refuse('Only a completed change can be undone.');
      if (e.undone) return refuse('Already undone.');
      if (e.op === 'undo') return refuse('Undo the original change instead.');
      const cur = { bookings: [], users: [], changes: [] };
      // Bookings: put back the "before" copies, remove ones the change added.
      const beforeB = (e.before.bookings || []).map(clone), afterIds = (e.after && e.after.bookings || []).map(b => b.id);
      const removeIds = afterIds.filter(id => !beforeB.some(b => b.id === id));
      cur.bookings = afterIds.map(id => this.byId(id)).filter(Boolean).map(clone);
      if (beforeB.length || removeIds.length) {
        const res = this.apply(beforeB, removeIds);
        if (!res.ok) return this.blocked(a, 'undo', res.problems, 'Cannot undo: the old time is taken now. ' + this.explainAll(res.problems));
      }
      if (e.before.users || (e.after && e.after.users)) {
        const bu = e.before.users || [], au = (e.after.users || []).map(u => u.id);
        cur.users = au.map(id => this.data.users.find(u => u.id === id)).filter(Boolean).map(clone);
        this.data.users = this.data.users.filter(u => !au.includes(u.id) || bu.some(x => x.id === u.id));
        bu.forEach(o => { const i = this.data.users.findIndex(u => u.id === o.id); if (i >= 0) this.data.users[i] = clone(o); else this.data.users.push(clone(o)); });
      }
      if (e.before.changes || (e.after && e.after.changes)) {
        const bc = e.before.changes || [], ac = (e.after.changes || []).map(c => c.id);
        this.data.changes = this.data.changes.filter(c => !ac.includes(c.id) || bc.some(x => x.id === c.id));
        bc.forEach(o => { const i = this.data.changes.findIndex(c => c.id === o.id); if (i >= 0) this.data.changes[i] = clone(o); else this.data.changes.push(clone(o)); });
      }
      if (e.before.settings) { cur.settings = clone(this.settings); this.data.settings = clone(e.before.settings); }
      e.undone = true; e.undoneBy = a;
      return this.done(a, 'undo', 'Undid: ' + e.summary + ' (by ' + e.whoName + ')', cur, clone(e.before), { undid: e.id });
    },
    reset(a, args, refuse) {
      const r = needCap(this, a, 'users', refuse, 'Only the manager can reset the demo.'); if (r) return r;
      this.reset(); this.log(a, 'reset', 'ok', 'Reset demo data to the sample week'); this.commit(); return { ok: true };
    }
  };
  OP_LABEL.toggleCap = 'Change a permission';

  window.RinkScheduleEngine = Engine; // exposed for tests and for a future server port
  window.RinkScheduleDefaultConfig = DEFAULT_CONFIG;

  /* ---------- Styles (themeable with CSS variables from the host page) ---------- */
  const CSS = `
:host{
  --_ink:var(--rs-ink,#17242b);--_muted:var(--rs-muted,#4a5a63);--_bg:var(--rs-surface,#ffffff);--_bg2:var(--rs-surface-2,#f1f5f6);
  --_line:var(--rs-line,#c6d2d7);--_accent:var(--rs-accent,#1d5c45);--_accent-ink:var(--rs-accent-ink,#ffffff);
  --_open:var(--rs-open,#e3f1e8);--_open-line:var(--rs-open-line,#2f7a52);--_held:var(--rs-held,#fff1d6);--_held-ink:var(--rs-held-ink,#7a4d00);
  --_booked:var(--rs-booked,#dbe4ea);--_booked-ink:var(--rs-booked-ink,#17242b);--_public:var(--rs-public,#fbe2df);--_public-ink:var(--rs-public-ink,#7f1b16);
  --_danger:var(--rs-danger,#a3241b);--_focus:var(--rs-focus,#b35c00);--_radius:var(--rs-radius,6px);--_col:var(--rs-col,22px);--_label:var(--rs-label-width,112px);
  display:block;font-family:var(--rs-font,inherit);color:var(--_ink);font-size:var(--rs-font-size,1rem);line-height:1.45;container-type:inline-size;
}
*{box-sizing:border-box}
[hidden]{display:none!important}
.rs{background:var(--_bg);border:1px solid var(--_line);border-radius:var(--_radius);padding:1.25rem}
h2,h3,h4{margin:0;line-height:1.2;font-family:var(--rs-heading-font,inherit)}
.rs-title{font-size:1.6rem;font-weight:700;letter-spacing:-0.01em}
.rs-sub{color:var(--_muted);margin:.25rem 0 0;font-size:.95rem}
.rs-head{display:flex;flex-wrap:wrap;gap:1rem;justify-content:space-between;align-items:flex-start}
.rs-actions{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center}
.rs-how{margin:1rem 0 0;padding:.75rem 1rem;background:var(--_bg2);border-radius:var(--_radius);font-size:.95rem}
.rs-how ol{margin:0;padding-left:1.2rem;display:flex;flex-wrap:wrap;gap:.25rem 1.75rem}
button,.btn{font:inherit;cursor:pointer;border-radius:var(--_radius);border:1px solid var(--_line);background:var(--_bg);color:var(--_ink);padding:.5rem .85rem;min-height:44px;text-decoration:none;display:inline-flex;align-items:center;gap:.35rem}
button:hover,.btn:hover{border-color:var(--_ink)}
.primary{background:var(--_accent);border-color:var(--_accent);color:var(--_accent-ink);font-weight:600}
.primary:hover{filter:brightness(1.1);border-color:var(--_accent)}
.quiet{border-color:transparent;background:transparent;text-decoration:underline;padding-inline:.4rem}
.danger{color:var(--_danger);border-color:var(--_danger)}
button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--_focus);outline-offset:2px}
button[disabled]{opacity:.55;cursor:not-allowed}
.rs-bar{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;justify-content:space-between;margin:1.25rem 0 .75rem}
.rs-nav{display:flex;gap:.35rem;align-items:center;flex-wrap:wrap}
.rs-range{font-weight:700;font-size:1.1rem;margin-left:.35rem}
.rs-tabs{display:inline-flex;border:1px solid var(--_line);border-radius:var(--_radius);overflow:hidden}
.rs-tabs button{border:0;border-radius:0;min-width:4.5rem;justify-content:center}
.rs-tabs button[aria-pressed=true]{background:var(--_ink);color:var(--_bg)}
.rs-legend{display:flex;flex-wrap:wrap;gap:.35rem 1rem;font-size:.85rem;color:var(--_muted);margin:0 0 .75rem;padding:0;list-style:none}
.rs-legend li{display:flex;align-items:center;gap:.35rem}
.sw{width:1rem;height:1rem;border-radius:3px;border:1px solid var(--_line);display:inline-block}
.k-open{background:var(--_open);border-color:var(--_open-line)}.k-booked{background:var(--_booked)}.k-public{background:var(--_public)}
.k-held{background:repeating-linear-gradient(135deg,var(--_held) 0 5px,var(--rs-held-2,#f3d79a) 5px 7px);border-color:var(--_held-ink)}
.k-resurface{background:repeating-linear-gradient(90deg,var(--rs-resurf-1,#e9eef0) 0 3px,var(--rs-resurf-2,#cfd9de) 3px 5px)}
/* Week view */
.rs-week{display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:.5rem}
.rs-day{border:1px solid var(--_line);border-radius:var(--_radius);padding:.5rem;min-width:0;background:var(--_bg)}
.rs-day.today{border-color:var(--_ink);box-shadow:inset 0 3px 0 var(--_ink)}
.rs-day .dayhd{font-size:.95rem}
.rs-day .dayhd button{border:0;padding:.2rem 0;min-height:auto;font-weight:700;text-decoration:underline;text-underline-offset:3px;background:none}
.rs-items{list-style:none;margin:.4rem 0 0;padding:0;display:grid;gap:.3rem}
.it{font-size:.82rem;border-radius:4px;padding:.3rem .4rem;background:var(--_booked);color:var(--_booked-ink);border:1px solid var(--rs-block-line,#9fb1bc)}
.it b{display:block;font-weight:600}
.it.public{background:var(--_public);color:var(--_public-ink);border-color:var(--_public-ink)}
.it.held{background:repeating-linear-gradient(135deg,var(--_held) 0 6px,var(--rs-held-2,#f6e2b6) 6px 8px);color:var(--_held-ink);border:1px dashed var(--_held-ink)}
.it .t{font-variant-numeric:tabular-nums}
.openbtn{width:100%;min-height:40px;font-size:.82rem;background:var(--_open);border:1px dashed var(--_open-line);color:var(--rs-open-ink,#163f2a);justify-content:flex-start;text-align:left;padding:.3rem .6rem;flex-direction:column;align-items:flex-start;gap:0}
.openbtn b{font-weight:700}
/* Day grid */
.rs-scroll{overflow-x:auto;border:1px solid var(--_line);border-radius:var(--_radius);background:var(--_bg)}
.grid{display:grid;grid-template-columns:var(--_label) repeat(var(--n),minmax(var(--_col),1fr));grid-auto-rows:minmax(54px,auto);position:relative;min-width:calc(var(--_label) + var(--n) * var(--_col) + 16px);padding:0 8px}
.grid .hr{grid-row:1;font-size:.75rem;color:var(--_muted);border-left:1px solid var(--_line);padding:.3rem .25rem;min-height:28px;white-space:nowrap}
.grid .corner{grid-row:1;grid-column:1}
.grid .rl{grid-column:1;font-size:.85rem;font-weight:600;padding:.4rem .5rem;border-top:1px solid var(--_line);background:var(--_bg2);position:sticky;left:0;z-index:3;display:flex;flex-direction:column;justify-content:center}
.grid .rl small{display:block;font-weight:400;color:var(--_muted)}
.grid .rl.group{border-top:2px solid var(--_ink)}
.cell{border-top:1px solid var(--_line);border-left:1px solid transparent;background:transparent;min-height:54px;padding:0;border-radius:0;margin:0}
.cell.h{border-left-color:var(--_line)}
button.cell{background:var(--_open);border-right:0;border-bottom:0;border-left:1px solid var(--rs-open-tick,#cfe5d7)}
button.cell.h{border-left-color:var(--_line)}
button.cell:hover{background:var(--rs-open-hover,#c9e6d3);border-color:var(--_open-line)}
button.cell.past{background:var(--_bg2);cursor:default}
.blk{z-index:2;margin:3px 1px;border-radius:4px;padding:.2rem .35rem;font-size:.75rem;line-height:1.2;overflow:hidden;background:var(--_booked);color:var(--_booked-ink);border:1px solid var(--rs-block-line,#9fb1bc);text-align:left;display:block;min-height:0;cursor:default;font-family:inherit}
.blk b{display:block;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.blk span{white-space:nowrap}
.blk.public{background:var(--_public);color:var(--_public-ink);border-color:var(--_public-ink)}
.blk.held{background:repeating-linear-gradient(135deg,var(--_held) 0 6px,var(--rs-held-2,#f6e2b6) 6px 8px);color:var(--_held-ink);border:1px dashed var(--_held-ink)}
.blk.rs-resurf{background:repeating-linear-gradient(90deg,var(--rs-resurf-1,#e9eef0) 0 3px,var(--rs-resurf-2,#cfd9de) 3px 5px);border:0;margin:6px 0;padding:0;z-index:1}
.blk.drag{cursor:grab;touch-action:none}
.blk.dragging{opacity:.85;box-shadow:0 6px 18px rgba(0,0,0,.25);z-index:9;cursor:grabbing}
button.blk:hover{border-color:var(--_ink)}
.nowline{position:absolute;top:0;bottom:0;width:2px;background:var(--_danger);z-index:4;pointer-events:none}
.nowline::before{content:"Now";position:absolute;top:2px;left:4px;font-size:.7rem;color:var(--_danger);font-weight:700}
.rs-openlist{margin-top:1rem}
.rs-openlist h3{font-size:1.05rem;margin-bottom:.5rem}
.rs-openlist ul{list-style:none;margin:0;padding:0;display:flex;flex-wrap:wrap;gap:.5rem}
.rs-openlist .openbtn{width:auto;flex-direction:row;gap:.4rem;font-size:.9rem}
.muted{color:var(--_muted)}
.note{font-size:.85rem;color:var(--_muted)}
/* Dialogs */
dialog{border:0;padding:0;border-radius:var(--_radius);max-width:min(640px,100vw - 1rem);width:100%;color:var(--_ink);background:var(--_bg);box-shadow:0 20px 60px rgba(0,0,0,.35);border:1px solid var(--_line);font-family:var(--rs-font,inherit)}
dialog::backdrop{background:rgba(15,25,30,.55)}
.dlg{padding:1.25rem 1.25rem 1rem;max-height:calc(100vh - 2rem);overflow:auto}
.dlg-head{display:flex;justify-content:space-between;gap:1rem;align-items:flex-start;margin-bottom:.75rem}
.dlg-head h2{font-size:1.35rem}
fieldset{border:0;border-top:1px solid var(--_line);margin:0;padding:.9rem 0 .4rem}
legend{font-weight:700;padding:0 .4rem 0 0;font-size:1rem}
.step{display:inline-flex;width:1.5rem;height:1.5rem;border-radius:50%;background:var(--_ink);color:var(--_bg);font-size:.8rem;align-items:center;justify-content:center;margin-right:.35rem}
.row{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:.6rem .75rem;margin:.5rem 0}
label{display:block;font-size:.9rem;font-weight:600}
label .hint,.hint{display:block;font-weight:400;color:var(--_muted);font-size:.82rem}
input,select,textarea{font:inherit;width:100%;margin-top:.25rem;padding:.5rem .6rem;border:1px solid var(--rs-input-line,#8b9ba3);border-radius:4px;background:var(--_bg);color:var(--_ink);min-height:44px}
textarea{min-height:64px}
.choices{display:flex;flex-wrap:wrap;gap:.4rem;margin:.4rem 0;border:0;padding:0}
.choices label{font-weight:500;border:1px solid var(--_line);border-radius:var(--_radius);padding:.45rem .7rem;display:flex;gap:.4rem;align-items:center;cursor:pointer;min-height:44px}
.choices input{width:auto;min-height:auto;margin:0}
.choices label:has(input:checked){border-color:var(--_accent);background:var(--_open);box-shadow:inset 0 0 0 1px var(--_accent)}
.choices label:has(input:disabled){opacity:.6;cursor:not-allowed}
.status{border-radius:var(--_radius);padding:.6rem .75rem;margin:.5rem 0;font-size:.92rem}
.status.ok{background:var(--_open);border:1px solid var(--_open-line);color:var(--rs-open-ink,#163f2a)}
.status.bad{background:var(--rs-bad-bg,#fdecea);border:1px solid var(--_danger);color:var(--rs-bad-ink,#7d1a13)}
.status.info{background:var(--_bg2);border:1px solid var(--_line)}
.status button{min-height:36px;margin-top:.4rem;padding:.3rem .7rem}
.dates{list-style:none;padding:0;margin:.35rem 0 0;font-size:.85rem;columns:2;column-gap:1rem}
.dates li.x{color:var(--rs-bad-ink,#7d1a13);text-decoration:line-through}
.price{border:2px solid var(--_ink);border-radius:var(--_radius);padding:.75rem 1rem;margin:1rem 0 .5rem}
.price h3{font-size:1rem;margin-bottom:.35rem}
.price table{width:100%;border-collapse:collapse;font-size:.92rem}
.price td{padding:.2rem 0;vertical-align:top}.price td:last-child{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}
.price tr.total td{border-top:1px solid var(--_ink);font-weight:700;font-size:1.05rem;padding-top:.4rem}
.dlg-foot{display:flex;gap:.5rem;justify-content:flex-end;flex-wrap:wrap;margin-top:.75rem;position:sticky;bottom:-1rem;background:var(--_bg);padding:.5rem 0}
.err{color:var(--_danger);font-size:.85rem;font-weight:600;margin:.2rem 0 0}
.done-ref{font-size:1.4rem;font-weight:700;letter-spacing:.03em}
/* Staff */
.queue{display:grid;gap:.75rem;margin:.75rem 0 1.25rem}
.req{border:2px solid var(--_held-ink);border-radius:var(--_radius);padding:.75rem 1rem;display:grid;gap:.35rem;background:var(--_bg)}
.req h4{font-size:1.05rem}
.req dl{display:grid;grid-template-columns:max-content 1fr;gap:.15rem .75rem;margin:0;font-size:.9rem}
.req dt{color:var(--_muted)}.req dd{margin:0}
.req .acts{display:flex;gap:.5rem;flex-wrap:wrap;margin-top:.35rem}
.sec{font-size:1.2rem;margin-top:1.25rem}
.outbox{list-style:none;padding:0;margin:.5rem 0 0;font-size:.88rem;display:grid;gap:.35rem}
.outbox li{border-bottom:1px solid var(--_line);padding:.3rem 0}
.signin{max-width:420px;margin:0 auto;padding:1rem 0}
.toast{margin:.5rem 0}
/* Board */
.board{background:var(--rs-board-bg,#0e1a20);color:var(--rs-board-ink,#f3f7f8);border-radius:var(--_radius);padding:1.5rem;min-height:100%}
.board-top{display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:.5rem;border-bottom:2px solid #3b5562;padding-bottom:.75rem}
.board-top h2{font-size:2rem;letter-spacing:.02em}
.clock{font-size:2rem;font-variant-numeric:tabular-nums;font-weight:700}
.onice{font-size:1.35rem;margin:.9rem 0;color:#cfe0e6}
.onice b{color:#fff}
.tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:1rem}
.tile{border:2px solid #3b5562;border-radius:10px;padding:1rem 1.25rem;display:grid;gap:.35rem;background:#132730}
.tile.busy{border-color:#7fd1a4;background:#123327}
.tile h3{font-size:1.2rem;text-transform:uppercase;letter-spacing:.08em;color:#9fb8c2}
.tile .num{font-size:3.5rem;font-weight:800;line-height:1;color:#fff}
.tile .who{font-size:1.9rem;font-weight:700;color:#fff;line-height:1.15}
.tile .when{font-size:1.15rem;color:#d6e4e9}
.tile .next{font-size:1.05rem;color:#b9ccd3;border-top:1px solid #3b5562;padding-top:.5rem;margin-top:.25rem}
.board-foot{margin-top:1rem;color:#9fb8c2;font-size:.95rem}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
@container (max-width: 760px){
  .rs{padding:.9rem}
  .rs-week{grid-template-columns:1fr}
  .rs-day{display:grid;grid-template-columns:5.5rem 1fr;gap:.5rem}
  .rs-items{margin:0}
  .tiles{grid-template-columns:1fr}
  .rs-title{font-size:1.35rem}
  .dates{columns:1}
}
@media (prefers-reduced-motion: reduce){*{transition:none!important;animation:none!important}}

.rs.console{border:0;border-radius:0;background:transparent;padding:0;--_col:var(--rs-console-col,16px)}
.blk.closed,.it.closed{background:repeating-linear-gradient(45deg,var(--rs-closed,#e4e7e9) 0 6px,var(--rs-closed-2,#d3d8db) 6px 9px);color:var(--_ink);border:1px solid var(--_muted)}
.blk.mine{box-shadow:inset 0 0 0 2px var(--_accent)}
.blk.dim{opacity:.35}
.ctabs{display:flex;flex-wrap:wrap;gap:.25rem;margin:1rem 0 .25rem;border-bottom:2px solid var(--_line)}
.ctabs button{border:1px solid transparent;border-bottom:0;border-radius:var(--_radius) var(--_radius) 0 0;margin-bottom:-2px;background:transparent}
.ctabs button[aria-current=page]{background:var(--_bg);border-color:var(--_line);border-bottom:2px solid var(--_bg);font-weight:700}
.demo-bar{display:flex;flex-wrap:wrap;gap:.5rem 1rem;align-items:center;border-top:1px dashed var(--_muted);border-bottom:1px dashed var(--_muted);padding:.5rem 0;margin:.75rem 0;font-size:.9rem}
.demo-bar select{width:auto;max-width:100%;min-width:0;min-height:40px}
.whoami{font-size:.92rem;color:var(--_muted)}
.whoami b{color:var(--_ink)}
.pill{display:inline-block;border:1px solid var(--_line);border-radius:999px;padding:.05rem .55rem;font-size:.78rem;white-space:nowrap}
.pill.ok{border-color:var(--_open-line);color:var(--rs-open-ink,#163f2a);background:var(--_open)}
.pill.bad{border-color:var(--_danger);color:var(--rs-bad-ink,#7d1a13);background:var(--rs-bad-bg,#fdecea)}
.pill.warn{border-color:var(--_held-ink);color:var(--_held-ink);background:var(--_held)}
.filters{display:flex;flex-wrap:wrap;gap:.5rem .75rem;align-items:flex-end;margin:.5rem 0}
.filters label{font-size:.82rem;display:grid;gap:.15rem}
.filters select,.filters input{width:auto;min-width:9rem;max-width:100%;min-height:40px}
.tblwrap{overflow-x:auto;border:1px solid var(--_line);border-radius:var(--_radius);margin:.5rem 0}
.tbl{border-collapse:collapse;width:100%;font-size:.88rem}
.tbl th,.tbl td{text-align:left;padding:.4rem .55rem;border-bottom:1px solid var(--_line);vertical-align:top}
.tbl thead th{background:var(--_bg2);font-weight:600;position:sticky;top:0}
.tbl td.c,.tbl th.c{text-align:center}
.tbl tr.undone td{color:var(--_muted);text-decoration:line-through}
.tbl input[type=checkbox]{width:20px;height:20px;min-height:0}
.tbl button{min-height:36px;padding:.25rem .6rem}
.yes{color:var(--rs-open-ink,#163f2a);font-weight:700}
.no{color:var(--_muted)}
.bulk{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;margin:.5rem 0}
.bulk select{width:auto;min-height:40px}
.caps{display:grid;grid-template-columns:repeat(auto-fill,minmax(15rem,1fr));gap:.35rem;margin:.5rem 0}
.caps label{display:flex;gap:.5rem;align-items:center;font-weight:400;font-size:.88rem;border:1px solid var(--_line);border-radius:var(--_radius);padding:.35rem .5rem}
.caps input{width:20px;height:20px;min-height:0;margin:0}
.caps .chg{font-size:.75rem;color:var(--_held-ink);margin-left:auto}
.ucard{border:1px solid var(--_line);border-radius:var(--_radius);padding:.6rem .8rem;margin:.5rem 0}
.ucard summary{cursor:pointer;display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;min-height:40px}
.ucard summary b{margin-right:.25rem}
.row3{display:flex;flex-wrap:wrap;gap:.5rem .75rem;align-items:flex-end}
.row3 label{display:grid;gap:.15rem;font-size:.85rem}
.row3 select,.row3 input{width:auto;min-width:8rem;min-height:40px}
.lockday{display:grid;gap:.5rem}
.lockrow{display:grid;grid-template-columns:minmax(9rem,1.2fr) 2fr auto;gap:.5rem 1rem;align-items:center;border:1px solid var(--_line);border-radius:var(--_radius);padding:.5rem .75rem}
.lockrow .t{font-variant-numeric:tabular-nums;color:var(--_muted);font-size:.85rem}
.lockrow form{display:flex;flex-wrap:wrap;gap:.35rem;align-items:center}
.lockrow select{width:auto;min-height:40px}
.phone{border:2px solid var(--_ink);border-radius:22px;max-width:340px;padding:1rem;background:var(--_bg2)}
.phone li{background:var(--_bg);border:1px solid var(--_line);border-radius:10px;padding:.5rem .6rem;margin:.4rem 0;list-style:none;font-size:.85rem}
.phone ul{padding:0;margin:0}
.tile.out{border-style:dashed;border-color:#8b9aa2;background:#1b2328}
.pairbox{max-width:460px;margin:2rem auto;color:#e9f1f4}
.pairbox input{background:#fff;color:#17242b}
@container (max-width: 760px){
  .lockrow{grid-template-columns:1fr}
  .ctabs button{padding:.4rem .55rem;font-size:.9rem}
}
`;

  /* ---------- The element ---------- */
  const SIGN_KEY = 'rs-signin', DEVICE_KEY = 'rs-device';
  const stamp = iso => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  const TABS = [
    { id: 'schedule', label: 'Schedule', show: s => true },
    { id: 'lockers', label: 'Locker rooms', show: s => s.has('checkin') || s.has('swapToday') || s.has('assignRooms') },
    { id: 'blackouts', label: 'Block-offs', show: s => s.has('blackouts') },
    { id: 'users', label: 'Users and permissions', show: s => s.has('users') },
    { id: 'audit', label: 'Audit log', show: s => s.has('audit') },
    { id: 'settings', label: 'Rates and settings', show: s => s.has('rates') },
    { id: 'app', label: 'Companion app (stub)', show: s => s.has('viewAll') }
  ];
  class RinkSchedule extends HTMLElement {
    static get observedAttributes() { return ['mode', 'view', 'date']; }
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.cfg = Object.assign({}, DEFAULT_CONFIG);
      this.msg = null; this.tab = 'schedule'; this.sel = new Set();
      this.f = { res: 'all', prog: 'all', status: 'all', q: '' }; this.af = { result: 'all', who: 'all' };
    }
    connectedCallback() {
      const sel = this.getAttribute('config');
      if (sel) { try { const el = document.querySelector(sel); if (el) this.cfg = Object.assign({}, DEFAULT_CONFIG, JSON.parse(el.textContent)); } catch (e) { console.warn('rink-schedule: bad config', e); } }
      if (window.RinkScheduleConfig) this.cfg = Object.assign({}, this.cfg, window.RinkScheduleConfig);
      this.store = Store.for(this.cfg);
      this.mode = this.getAttribute('mode') || 'public';
      this.view = this.getAttribute('view') || (this.mode === 'staff' ? 'day' : 'week');
      this.date = this.getAttribute('date') || todayKey();
      const hl = parseInt(this.getAttribute('heading-level') || '2', 10);
      this.hl = Math.min(6, Math.max(1, hl));
      this.shadowRoot.innerHTML = '<style>' + CSS + '</style><div id="main"></div><dialog id="dlg" aria-labelledby="dlg-title"></dialog><div class="sr" role="status" aria-live="polite" id="live"></div>';
      this.$main = this.shadowRoot.getElementById('main');
      this.$dlg = this.shadowRoot.getElementById('dlg');
      this.$live = this.shadowRoot.getElementById('live');
      this._sub = () => this.render();
      this.store.subs.add(this._sub);
      this.shadowRoot.addEventListener('click', e => this.onClick(e));
      this.shadowRoot.addEventListener('input', e => this.onInput(e));
      this.shadowRoot.addEventListener('change', e => this.onChange(e));
      this.shadowRoot.addEventListener('submit', e => this.onSubmit(e));
      this.shadowRoot.addEventListener('pointerdown', e => this.onPointerDown(e));
      if (this.mode === 'board') this._tick = setInterval(() => this.render(), 30000);
      this.render();
    }
    disconnectedCallback() { this.store && this.store.subs.delete(this._sub); clearInterval(this._tick); }
    attributeChangedCallback(n, o, v) { if (!this.store || o === v) return; if (n === 'mode') this.mode = v; if (n === 'view') this.view = v; if (n === 'date') this.date = v; this.render(); }

    /* ----- Who is using this screen ----- */
    get sign() { try { return JSON.parse(sessionStorage.getItem(SIGN_KEY)) || {}; } catch (e) { return {}; } }
    set sign(v) { if (v) sessionStorage.setItem(SIGN_KEY, JSON.stringify(v)); else sessionStorage.removeItem(SIGN_KEY); }
    get actor() {
      if (this.mode === 'board') return localStorage.getItem(DEVICE_KEY) || '';
      if (this.mode === 'staff') { const s = this.sign; return s.step === 'done' ? s.user : ''; }
      return 'public';
    }
    get caps() { return this.store.caps(this.actor); }
    can(c) { return this.store.can(this.actor, c); }
    get console() { return this.mode === 'staff' && !!this.actor; }
    get staff() { return this.console && this.can('viewAll'); } // full staff view: names, rooms, contacts
    get creating() { return this.console && this.can('create'); }
    list() { return this.store.bookingsFor(this.actor); }
    announce(t) { this.$live.textContent = ''; setTimeout(() => { this.$live.textContent = t; }, 30); }
    H(level, cls, html) { const l = Math.min(6, this.hl + level); return '<h' + l + (cls ? ' class="' + cls + '"' : '') + '>' + html + '</h' + l + '>'; }
    label(b) {
      if (b.kind === 'blackout') return 'Closed: ' + b.label;
      if (this.staff) return b.label + (b.status === 'requested' ? ' (request)' : '');
      if (b.private) return b.label;
      if (this.console) return b.label + (b.status === 'requested' ? ' (request)' : '');
      if (b.status === 'requested') return 'Requested';
      if (b.kind === 'private') return 'Private rental';
      return b.label;
    }
    cls(b) { return b.kind === 'blackout' ? 'closed' : b.status === 'requested' ? 'held' : b.kind === 'public' ? 'public' : ''; }
    rt(id) { return this.store.rt(id); }
    dirUrl() {
      const a = encodeURIComponent(this.cfg.address);
      const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
      return apple ? 'https://maps.apple.com/?daddr=' + a : 'https://www.google.com/maps/dir/?api=1&destination=' + a;
    }
    toast(kind, html) { this.msg = { kind, html }; }
    refusedHtml(r) { return (r.refused ? '<b>Not allowed.</b> ' : '<b>Blocked.</b> ') + esc(r.reason || 'That did not work.') + (r.refused ? ' This attempt was logged.' : ''); }

    /* ----- Render ----- */
    render() {
      if (!this.$main) return;
      const keepScroll = this.shadowRoot.querySelector('.rs-scroll');
      const sx = keepScroll ? keepScroll.scrollLeft : null;
      if (this.mode === 'board') { this.$main.innerHTML = this.renderBoard(); return; }
      if (this.mode === 'staff' && !this.actor) { this.$main.innerHTML = this.renderSignIn(); return; }
      const c = this.cfg;
      let h = '<div class="rs' + (this.console ? ' console' : '') + '" part="root">';
      if (this.console) {
        const u = this.store.user(this.actor), caps = this.caps;
        h += '<div class="rs-head"><div>' + this.H(0, 'rs-title', 'Master schedule') + '<p class="rs-sub">' + esc(c.facility) + '. All ice, locker rooms and the ' + esc(c.gatheringRoom.name.toLowerCase()) + ' in one place. Times are ' + esc(c.zoneLabel) + '.</p>' +
          '<p class="whoami">Signed in as <b>' + esc(u ? u.name : '?') + '</b>, ' + esc(u && c.roles[u.role] ? c.roles[u.role].label : '') + (u && u.program ? ', ' + esc(u.team || u.program) : '') + '.</p></div><div class="rs-actions">';
        if (caps.has('create')) h += '<button class="primary" data-act="new">Add booking</button>';
        else if (caps.has('request')) h += '<button class="primary" data-act="new">Request ice time</button>';
        if (caps.has('users')) h += '<button data-act="reset">Reset demo data</button>';
        h += '<button class="quiet" data-act="signout">Sign out</button></div></div>';
        h += this.renderSwitcher();
        if (!u || u.status !== 'active' || !caps.size) {
          h += '<div class="status bad" role="alert">This account is switched off or has no permissions right now. Ask the rink manager.</div></div>';
          this.$main.innerHTML = h; return;
        }
        const tabs = TABS.filter(t => t.show(caps));
        if (!tabs.some(t => t.id === this.tab)) this.tab = 'schedule';
        h += '<nav class="ctabs" aria-label="Master schedule sections">' + tabs.map(t => '<button data-act="tab" data-t="' + t.id + '"' + (t.id === this.tab ? ' aria-current="page"' : '') + '>' + esc(t.label) + '</button>').join('') + '</nav>';
        if (this.msg) h += '<div class="status ' + this.msg.kind + ' toast" role="alert">' + this.msg.html + '</div>';
        if (this.tab === 'schedule') h += this.renderSchedule();
        else if (this.tab === 'lockers') h += this.renderLockers();
        else if (this.tab === 'blackouts') h += this.renderBlackouts();
        else if (this.tab === 'users') h += this.renderUsers();
        else if (this.tab === 'audit') h += this.renderAudit();
        else if (this.tab === 'settings') h += this.renderSettings();
        else if (this.tab === 'app') h += this.renderApp();
      } else {
        h += '<div class="rs-head"><div>' + this.H(0, 'rs-title', 'Ice schedule') + '<p class="rs-sub">' + esc(c.facility) + '. Times are ' + esc(c.zoneLabel) + '.</p></div><div class="rs-actions">' +
          '<button class="primary" data-act="new">Request ice time</button><a class="btn" href="' + esc(this.dirUrl()) + '" target="_blank" rel="noopener">Directions to the rink</a></div></div>';
        h += '<div class="rs-how"><ol><li>Tap a green open time.</li><li>Pick full or half ice, and repeats if you need them.</li><li>See the price, then send. Staff confirm before it is booked.</li></ol></div>';
        if (this.msg) h += '<div class="status ' + this.msg.kind + ' toast" role="alert">' + this.msg.html + '</div>';
        h += this.renderCalendar();
      }
      h += '</div>';
      this.$main.innerHTML = h;
      const sc = this.shadowRoot.querySelector('.rs-scroll');
      if (sc) {
        if (sx != null) sc.scrollLeft = sx;
        else if (this.date === todayKey()) { const nl = sc.querySelector('.nowline'); if (nl) sc.scrollLeft = Math.max(0, nl.offsetLeft - 200); }
      }
    }
    renderSwitcher() {
      const users = this.store.data.users.filter(u => u.role !== 'display');
      return '<div class="demo-bar" role="group" aria-label="Demo role switcher"><span><b>Demo only.</b> Try another role. Every user is made up.</span><label class="sr" for="switchto">Switch to</label><select id="switchto" name="switchto">' +
        users.map(u => '<option value="' + u.id + '"' + (u.id === this.actor ? ' selected' : '') + '>' + esc(u.name) + ' · ' + esc((this.cfg.roles[u.role] || {}).label || u.role) + (u.status !== 'active' ? ' (' + u.status + ')' : '') + '</option>').join('') +
        '</select><button data-act="switch">Switch user</button></div>';
    }
    renderCalendar() {
      const c = this.cfg, isWeek = this.view === 'week', isList = this.view === 'list';
      const mon = mondayOf(this.date);
      const rangeLabel = isWeek || isList ? dayName(mon, { month: 'short', day: 'numeric' }) + ' – ' + dayName(addDays(mon, 6), { month: 'short', day: 'numeric', year: 'numeric' }) : dayName(this.date, { weekday: 'long', month: 'long', day: 'numeric' });
      const unit = isWeek || isList ? 'week' : 'day';
      let h = '<div class="rs-bar"><div class="rs-nav"><button data-act="prev" aria-label="Previous ' + unit + '">‹ Prev</button><button data-act="today">Today</button><button data-act="next" aria-label="Next ' + unit + '">Next ›</button><span class="rs-range" aria-live="polite">' + esc(rangeLabel) + '</span></div>' +
        '<div class="rs-tabs" role="group" aria-label="View"><button data-act="view" data-v="week" aria-pressed="' + isWeek + '">Week</button><button data-act="view" data-v="day" aria-pressed="' + (!isWeek && !isList) + '">Day</button>' + (this.console ? '<button data-act="view" data-v="list" aria-pressed="' + isList + '">List</button>' : '') + '</div></div>';
      h += '<ul class="rs-legend" aria-label="Key"><li><span class="sw k-open"></span>Open</li><li><span class="sw k-booked"></span>Booked</li><li><span class="sw k-public"></span>Public skate and drop-in</li><li><span class="sw k-held"></span>Requested, waiting for staff</li><li><span class="sw closed" style="background:repeating-linear-gradient(45deg,#e4e7e9 0 4px,#d3d8db 4px 6px)"></span>Closed</li>' + (isWeek ? '' : '<li><span class="sw k-resurface"></span>' + esc(c.buffers.postLabel) + '</li>') + '</ul>';
      h += isList ? this.renderList(mon) : isWeek ? this.renderWeek(mon) : this.renderDay(this.date);
      return h;
    }
    renderFilters() {
      const c = this.cfg, f = this.f;
      const o = (v, t, cur) => '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(t) + '</option>';
      return '<div class="filters" role="group" aria-label="Filters">' +
        '<label>Resource<select name="f-res">' + o('all', 'Everything', f.res) + o('ice-full', 'Full sheet', f.res) + o('ice-1a', 'Half 1a', f.res) + o('ice-1b', 'Half 1b', f.res) + c.lockerRooms.map((n, i) => o('L' + i, n, f.res)).join('') + o('G', c.gatheringRoom.name, f.res) + '</select></label>' +
        '<label>Team or league<select name="f-prog">' + o('all', 'All', f.prog) + c.programs.map(p => o(p, p, f.prog)).join('') + o('none', 'Independent renters', f.prog) + '</select></label>' +
        '<label>Status<select name="f-status">' + o('all', 'All', f.status) + o('approved', 'Booked', f.status) + o('requested', 'Requested', f.status) + o('blackout', 'Closed', f.status) + o('checkedin', 'Checked in', f.status) + '</select></label>' +
        '<label>Search<input name="f-q" type="search" value="' + esc(f.q) + '" placeholder="Team name"></label>' +
        (f.res !== 'all' || f.prog !== 'all' || f.status !== 'all' || f.q ? '<button class="quiet" data-act="clearf">Clear filters</button>' : '') + '</div>';
    }
    passes(b) {
      if (!this.console) return true;
      const f = this.f;
      if (f.res !== 'all') {
        if (f.res.startsWith('ice-')) { const u = f.res.slice(4); if (u === 'full' ? b.ice !== 'full' : !units(b.ice).includes(u)) return false; }
        else if (f.res === 'G') { if (!b.gathering) return false; }
        else if (!(b.lockers || []).includes(+f.res.slice(1))) return false;
      }
      if (f.prog !== 'all' && (f.prog === 'none' ? b.program : b.program !== f.prog)) return false;
      if (f.status === 'blackout' ? b.kind !== 'blackout' : f.status === 'checkedin' ? !b.checkedIn : f.status !== 'all' && (b.status !== f.status || b.kind === 'blackout')) return false;
      if (f.q && !String(b.label).toLowerCase().includes(f.q.toLowerCase())) return false;
      return true;
    }
    dayItems(date) {
      return this.list().filter(b => b.date === date && Engine.live(b) && this.passes(b)).sort((a, b) => a.start - b.start || String(a.ice).localeCompare(String(b.ice)));
    }
    futureOpen(date, ice, minLen) {
      const t = todayKey(); if (date < t) return [];
      let w = Engine.openWindows(date, ice, this.store.all, this.cfg, minLen);
      if (date === t) { const n = Math.ceil(nowMin() / this.cfg.step) * this.cfg.step; w = w.map(([s, e]) => [Math.max(s, n), e]).filter(([s, e]) => e - s >= minLen); }
      return w;
    }
    renderWeek(mon) {
      let h = '<div class="rs-week">';
      const showOpen = !this.staff && this.can('request');
      for (let i = 0; i < 7; i++) {
        const d = addDays(mon, i);
        const items = this.dayItems(d).filter(b => b.ice);
        const opens = showOpen ? this.futureOpen(d, 'full', 45).map(w => ({ open: true, start: w[0], end: w[1] })) : [];
        const all = items.map(b => ({ b, start: b.start })).concat(opens).sort((a, b) => a.start - b.start);
        h += '<section class="rs-day' + (d === todayKey() ? ' today' : '') + '" aria-label="' + esc(dayName(d)) + '">' + this.H(1, 'dayhd', '<button data-act="goday" data-d="' + d + '" aria-label="Open day view for ' + esc(dayName(d)) + '">' + esc(shortDay(d)) + '</button>') + '<ul class="rs-items">';
        for (const x of all) {
          if (x.open) { h += '<li><button class="openbtn" data-act="req" data-d="' + d + '" data-s="' + x.start + '" data-ice="full" aria-label="Request open ice ' + esc(dayName(d)) + ' from ' + fmt(x.start) + '"><b>Open ice</b><span class="t">' + fmtShort(x.start) + '–' + fmtShort(x.end) + '</span></button></li>'; continue; }
          const b = x.b;
          h += '<li class="it ' + this.cls(b) + '"><span class="t">' + fmtShort(b.start) + '–' + fmtShort(b.end) + (b.ice !== 'full' ? ' · ' + iceShort(b.ice) : '') + '</span><b>' + esc(this.label(b)) + '</b>' +
            ((b.lockers || []).length && b.status === 'approved' && b.kind !== 'private' && b.kind !== 'blackout' ? '<span>' + b.lockers.map(r => 'Room ' + (r + 1)).join(', ') + '</span>' : '') + '</li>';
        }
        if (!all.length) h += '<li class="muted">No ice times</li>';
        h += '</ul></section>';
      }
      return h + '</div>';
    }
    rows() {
      const c = this.cfg;
      const r = [{ id: '1a', name: 'Half 1a', sub: 'Main ice, north' }, { id: '1b', name: 'Half 1b', sub: 'Main ice, south' }];
      if (this.staff) {
        c.lockerRooms.forEach((n, i) => r.push({ id: 'L' + i, name: n, locker: i, group: i === 0 }));
        r.push({ id: 'G', name: c.gatheringRoom.name, room: true, group: true });
      }
      return r;
    }
    renderDay(date) {
      const c = this.cfg, n = (c.close - c.open) / c.step, rows = this.rows();
      const col = m => Math.round((Math.max(c.open, Math.min(c.close, m)) - c.open) / c.step) + 2;
      const rowOf = id => rows.findIndex(r => r.id === id) + 2;
      const isToday = date === todayKey(), past = date < todayKey(), nm = nowMin();
      const cellsReq = !this.staff && this.can('request'), drag = this.can('move');
      let h = '<div class="rs-scroll" tabindex="0" role="region" aria-label="' + (this.staff ? 'Resource grid' : 'Day grid') + ' for ' + esc(dayName(date)) + '. Scroll sideways for more times."><div class="grid" style="--n:' + n + '" data-grid>';
      h += '<div class="corner"></div>';
      for (let m = c.open; m < c.close; m += 60) h += '<div class="hr" style="grid-column:' + col(m) + ' / span 4">' + fmtShort(m) + '</div>';
      rows.forEach((r, ri) => {
        const gr = ri + 2;
        h += '<div class="rl' + (r.group ? ' group' : '') + '" style="grid-row:' + gr + '">' + esc(r.name) + (r.sub ? '<small>' + esc(r.sub) + '</small>' : '') + '</div>';
        const occ = !r.locker && !r.room ? this.store.all.filter(b => Engine.live(b) && b.date === date && units(b.ice).includes(r.id)).map(b => Engine.iceOcc(b, c)) : [];
        for (let m = c.open; m < c.close; m += c.step) {
          const hcls = (m % 60 === 0 ? ' h' : '');
          if (cellsReq && !r.locker && !r.room) {
            const isPast = past || (isToday && m < nm) || occ.some(o => overlap(o, [m, m + c.step]));
            h += '<button class="cell' + hcls + (isPast ? ' past' : '') + '" tabindex="-1" style="grid-row:' + gr + ';grid-column:' + col(m) + '" ' + (isPast ? 'disabled aria-hidden="true"' : 'data-act="req" data-d="' + date + '" data-s="' + m + '" data-ice="' + r.id + '" aria-label="Request ' + esc(r.name) + ' at ' + fmt(m) + '"') + '></button>';
          } else h += '<div class="cell' + hcls + '" style="grid-row:' + gr + ';grid-column:' + col(m) + '"></div>';
        }
      });
      for (const b of this.dayItems(date)) {
        const lbl = esc(this.label(b)), t = range(b.start, b.end);
        const clickable = this.console;
        const mine = this.console && !this.staff && this.store.mine(this.actor, b);
        if (b.ice) {
          const rr = b.ice === 'full' ? rowOf('1a') + ' / span 2' : String(rowOf(b.ice));
          const aria = lbl + ', ' + iceName(c, b.ice) + ', ' + t + ((b.lockers || []).length && this.staff && b.kind !== 'blackout' ? ', ' + b.lockers.map(i => c.lockerRooms[i]).join(', ') : '');
          const tag = clickable ? 'button' : 'div';
          h += '<' + tag + ' class="blk ' + this.cls(b) + (mine ? ' mine' : '') + (drag && !past && b.kind !== 'blackout' ? ' drag' : '') + '" style="grid-row:' + rr + ';grid-column:' + col(b.start) + ' / ' + col(b.end) + '" ' +
            (clickable ? 'data-act="open" data-id="' + b.id + '" aria-label="' + aria + '. Open details."' : 'role="note" aria-label="' + aria + '"') + ' title="' + aria + '"><b>' + lbl + '</b><span>' + fmtShort(b.start) + '–' + fmtShort(b.end) + '</span></' + tag + '>';
          if (c.buffers.post && b.kind !== 'blackout') h += '<div class="blk rs-resurf" aria-hidden="true" title="' + esc(c.buffers.postLabel) + '" style="grid-row:' + rr + ';grid-column:' + col(b.end) + ' / ' + col(b.end + c.buffers.post) + '"></div>';
        }
        if (this.staff) {
          const lo = Engine.lockOcc(b, c);
          (b.lockers || []).forEach(i => { h += '<button class="blk lock ' + this.cls(b) + '" data-act="open" data-id="' + b.id + '" style="grid-row:' + rowOf('L' + i) + ';grid-column:' + col(lo[0]) + ' / ' + col(lo[1]) + '" aria-label="' + esc(c.lockerRooms[i]) + ': ' + lbl + ', ' + range(lo[0], lo[1]) + '"><b>' + lbl + '</b><span>' + fmtShort(lo[0]) + '–' + fmtShort(lo[1]) + '</span></button>'; });
          const ro = Engine.roomOcc(b);
          if (ro) h += '<button class="blk lock ' + this.cls(b) + '" data-act="open" data-id="' + b.id + '" style="grid-row:' + rowOf('G') + ';grid-column:' + col(ro[0]) + ' / ' + col(ro[1]) + '" aria-label="' + esc(c.gatheringRoom.name) + ': ' + lbl + '"><b>' + lbl + '</b><span>' + fmtShort(ro[0]) + '–' + fmtShort(ro[1]) + '</span></button>';
        }
      }
      if (isToday && nm >= c.open && nm < c.close) h += '<div class="nowline" style="left:calc(8px + var(--_label) + (100% - 16px - var(--_label)) * ' + ((nm - c.open) / (c.close - c.open)).toFixed(4) + ')"></div>';
      h += '</div></div>';
      if (!this.staff) {
        const full = this.futureOpen(date, 'full', 45);
        const halves = ['1a', '1b'].flatMap(u => this.futureOpen(date, u, 45).filter(w => !full.some(f => f[0] <= w[0] && f[1] >= w[1])).map(w => ({ u, w })));
        h += '<div class="rs-openlist">' + this.H(1, '', 'Open ice on ' + esc(dayName(date))) + '<ul>';
        full.forEach(w => { h += '<li><button class="openbtn" data-act="req" data-d="' + date + '" data-s="' + w[0] + '" data-ice="full"><b>Full sheet</b>' + range(w[0], w[1]) + '</button></li>'; });
        halves.forEach(({ u, w }) => { h += '<li><button class="openbtn" data-act="req" data-d="' + date + '" data-s="' + w[0] + '" data-ice="' + u + '"><b>Half ' + u + ' only</b>' + range(w[0], w[1]) + '</button></li>'; });
        if (!full.length && !halves.length) h += '<li class="muted">No open ice left on this day. Try the next day.</li>';
        h += '</ul><p class="note">Every ice time is followed by ' + c.buffers.post + ' minutes of ' + esc(c.buffers.postLabel.toLowerCase()) + '. Open times already allow for it.</p></div>';
      } else h += '<p class="note">' + (drag ? 'Drag an ice booking sideways to move it, or between Half 1a and Half 1b. Moves that would clash are blocked. ' : '') + 'Click any booking for details' + (drag ? ', room changes and series edits' : '') + '.</p>';
      return h;
    }
    renderList(mon) {
      const items = []; for (let i = 0; i < 7; i++) items.push(...this.dayItems(addDays(mon, i)));
      const c = this.cfg, bulk = this.can('move') || this.can('cancel') || this.can('approve');
      [...this.sel].forEach(id => { if (!items.some(b => b.id === id)) this.sel.delete(id); });
      let h = '';
      if (bulk) h += '<div class="bulk" role="group" aria-label="Bulk actions"><span>' + this.sel.size + ' selected.</span>' +
        (this.can('move') ? '<label class="sr" for="bulkdelta">Move by</label><select id="bulkdelta" name="bulkdelta">' + [-60, -30, -15, 15, 30, 60].map(d => '<option value="' + d + '"' + (d === 30 ? ' selected' : '') + '>' + (d > 0 ? '+' : '−') + Math.abs(d) + ' min</option>').join('') + '</select><button data-act="bulkmove"' + (this.sel.size ? '' : ' disabled') + '>Move selected</button>' : '') +
        (this.can('approve') ? '<button data-act="bulkapprove"' + (this.sel.size ? '' : ' disabled') + '>Approve selected requests</button>' : '') +
        (this.can('cancel') ? '<button class="danger" data-act="bulkcancel"' + (this.sel.size ? '' : ' disabled') + '>Cancel selected</button>' : '') + '</div>';
      h += '<div class="tblwrap"><table class="tbl"><thead><tr>' + (bulk ? '<th class="c"><span class="sr">Select</span></th>' : '') + '<th>Date</th><th>Time</th><th>Ice</th><th>Rooms</th><th>Booking</th><th>Program</th><th>Status</th><th><span class="sr">Open</span></th></tr></thead><tbody>';
      for (const b of items) {
        const st = b.kind === 'blackout' ? '<span class="pill">Closed</span>' : b.status === 'requested' ? '<span class="pill warn">Requested</span>' : b.checkedIn ? '<span class="pill ok">Checked in</span>' : '<span class="pill">Booked</span>';
        h += '<tr>' + (bulk ? '<td class="c">' + (b.kind === 'blackout' ? '' : '<input type="checkbox" data-sel="' + b.id + '" aria-label="Select ' + esc(this.label(b)) + ' ' + esc(shortDay(b.date)) + '"' + (this.sel.has(b.id) ? ' checked' : '') + '>') + '</td>' : '') +
          '<td>' + esc(shortDay(b.date)) + '</td><td>' + range(b.start, b.end) + '</td><td>' + esc(b.ice ? iceShort(b.ice) : '—') + '</td><td>' + ((b.lockers || []).map(i => 'LR ' + (i + 1)).join(', ') || '—') + '</td>' +
          '<td>' + esc(this.label(b)) + '</td><td>' + esc(b.program || (b.kind === 'blackout' ? '' : 'Independent')) + '</td><td>' + st + '</td><td><button data-act="open" data-id="' + b.id + '">Open</button></td></tr>';
      }
      if (!items.length) h += '<tr><td colspan="9" class="muted">Nothing matches these filters this week.</td></tr>';
      return h + '</tbody></table></div>';
    }

    /* ----- Console tabs ----- */
    renderSchedule() {
      let h = '';
      if (this.can('approve')) h += this.renderQueue() + this.renderChanges(true);
      else if (this.can('requestChange')) h += this.renderChanges(false);
      if (!this.staff && this.console) h += '<p class="note">You see your own ' + (this.store.user(this.actor).team ? 'team' : 'program') + ' in full, outlined in your accent color. Other groups show as booked times only. Click your own ice to ask staff for a change, trade or release.</p>';
      h += this.renderFilters() + this.renderCalendar();
      if (this.staff) h += this.renderOutbox();
      return h;
    }
    groupsOf(status) {
      const m = new Map();
      this.store.all.filter(b => b.status === status && b.kind !== 'blackout').sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start)
        .forEach(b => { if (!m.has(b.seriesId)) m.set(b.seriesId, []); m.get(b.seriesId).push(b); });
      return [...m.values()];
    }
    priceOf(b, count) {
      const r = this.rt(b.renterType), rate = b.ice === 'full' ? r.full : r.half, hrs = (b.end - b.start) / 60;
      const room = b.gathering ? b.gathering.hours * this.store.settings.roomRate : 0;
      return { rate, hrs, ice: rate * hrs, room, per: rate * hrs + room, total: (rate * hrs + room) * (count || 1) };
    }
    renderQueue() {
      const gs = this.groupsOf('requested');
      let h = this.H(1, 'sec', 'Requests waiting (' + gs.length + ')');
      if (!gs.length) return h + '<p class="muted">No requests waiting.</p>';
      h += '<div class="queue">';
      for (const g of gs) {
        const b = g[0], p = this.priceOf(b, g.length);
        h += '<article class="req" data-series="' + esc(b.seriesId) + '">' + this.H(2, '', esc(b.label) + (b.ref ? ' <span class="muted">' + esc(b.ref) + '</span>' : '')) + '<dl>' +
          '<dt>When</dt><dd>' + (g.length > 1 ? g.length + ' dates: ' + g.slice(0, 3).map(x => esc(shortDay(x.date))).join(', ') + (g.length > 3 ? ' and ' + (g.length - 3) + ' more' : '') : esc(dayName(b.date))) + ', ' + range(b.start, b.end) + '</dd>' +
          '<dt>Ice</dt><dd>' + esc(iceName(this.cfg, b.ice)) + '</dd>' +
          '<dt>Group</dt><dd>' + esc(this.rt(b.renterType).label) + ', ' + esc(b.activity) + ', ' + esc(b.skaters) + ' skaters' + (b.program ? ' (' + esc(b.program) + ')' : '') + '</dd>' +
          '<dt>Rooms</dt><dd>' + (b.lockersNeeded ? plural(b.lockersNeeded, 'locker room') + ' (assign on approve)' : 'No locker rooms') + (b.gathering ? '. ' + esc(this.cfg.gatheringRoom.name) + ' ' + b.gathering.hours + ' hr ' + b.gathering.when : '') + '</dd>' +
          '<dt>Contact</dt><dd>' + esc(b.contact.name) + ', ' + esc(b.contact.phone) + ', ' + esc(b.contact.email) + '</dd>' +
          (b.notes ? '<dt>Notes</dt><dd>' + esc(b.notes) + '</dd>' : '') +
          '<dt>Price shown</dt><dd>' + money(p.total) + (g.length > 1 ? ' (' + money(p.per) + ' x ' + g.length + ')' : '') + '</dd></dl>' +
          '<div class="acts"><button class="primary" data-act="approve" data-s="' + esc(b.seriesId) + '">Approve and assign rooms</button><button data-act="decline" data-s="' + esc(b.seriesId) + '">Decline</button><button class="quiet" data-act="goto" data-d="' + b.date + '">Show on grid</button></div></article>';
      }
      return h + '</div>';
    }
    changeText(ch) {
      const b = this.store.byId(ch.bookingId); if (!b) return 'Booking removed';
      let t = esc(b.label) + ', ' + esc(shortDay(b.date)) + ' ' + range(b.start, b.end) + ': ';
      if (ch.type === 'release') t += 'give this ice back to the rink';
      else if (ch.type === 'move') t += 'move to ' + esc(shortDay(ch.patch.date)) + ' ' + range(ch.patch.start, ch.patch.end) + ', ' + esc(iceName(this.cfg, ch.patch.ice));
      else { const o = this.store.byId(ch.withId); t += 'trade with ' + (o ? esc(o.label) + ', ' + esc(shortDay(o.date)) + ' ' + range(o.start, o.end) : 'a removed booking'); }
      return t;
    }
    renderChanges(staffSide) {
      const all = this.store.data.changes.filter(ch => staffSide ? ch.status === 'pending' : ch.by === this.actor);
      let h = this.H(1, 'sec', (staffSide ? 'Change requests waiting' : 'My change requests') + ' (' + all.length + ')');
      if (!all.length) return h + '<p class="muted">' + (staffSide ? 'No change requests waiting.' : 'None yet. Click your own ice on the grid to ask for a change.') + '</p>';
      h += '<div class="queue">';
      for (const ch of all) {
        const by = this.store.user(ch.by);
        h += '<article class="req chg">' + this.H(2, '', (ch.type === 'trade' ? 'Trade' : ch.type === 'release' ? 'Release' : 'Move') + ' request') + '<p>' + this.changeText(ch) + '.</p>' +
          '<p class="note">From ' + esc(by ? by.name : ch.by) + ', ' + esc(stamp(ch.at)) + ' ' + esc(this.cfg.zoneLabel) + '. ' + (ch.note ? 'Note: ' + esc(ch.note) : '') + '</p>' +
          (staffSide ? '<div class="acts"><button class="primary" data-act="chok" data-c="' + ch.id + '">Approve change</button><button data-act="chno" data-c="' + ch.id + '">Decline change</button></div>'
            : '<p><span class="pill ' + (ch.status === 'approved' ? 'ok' : ch.status === 'declined' ? 'bad' : 'warn') + '">' + (ch.status === 'pending' ? 'Waiting for staff' : ch.status === 'approved' ? 'Approved' : 'Declined') + '</span>' + (ch.reason ? ' ' + esc(ch.reason) : '') + '</p>') + '</article>';
      }
      return h + '</div>';
    }
    renderOutbox() {
      const o = this.store.data.outbox.slice(0, 6);
      return this.H(1, 'sec', 'Notices to renters') + '<p class="note">Demo: these are drafts. Nothing is sent from this prototype.</p>' +
        (o.length ? '<ul class="outbox">' + o.map(x => '<li><b>' + esc(x.subject) + '</b><br>To ' + esc(x.to) + '. ' + esc(x.text) + '</li>').join('') + '</ul>' : '<p class="muted">None yet.</p>');
    }
    renderLockers() {
      const c = this.cfg, any = this.can('assignRooms'), d = any ? (this.lockDate || todayKey()) : todayKey();
      const items = this.store.all.filter(b => b.date === d && b.status === 'approved').sort((a, b) => a.start - b.start);
      const outs = items.filter(b => b.kind === 'blackout' && (b.lockers || []).length);
      let h = this.H(1, 'sec', 'Locker room assignments, ' + esc(dayName(d)));
      h += any ? '<form data-form="lockdate" class="row3"><label>Date<input type="date" name="date" value="' + d + '"></label><button type="submit">Show</button></form>'
        : '<p class="note">Front desk can swap rooms and check teams in for today. Every swap runs the clash check and goes in the audit log. Other dates are set by a scheduler.</p>';
      if (outs.length) h += '<div class="status info">' + outs.map(b => esc(b.lockers.map(i => c.lockerRooms[i]).join(', ')) + ' out of service ' + range(b.start, b.end) + ': ' + esc(b.label)).join('<br>') + '</div>';
      h += '<div class="lockday">';
      const rows = items.filter(b => b.kind !== 'blackout' && ((b.lockers || []).length || b.lockersNeeded));
      for (const b of rows) {
        const lo = Engine.lockOcc(b, c), used = Engine.usedLockers(b, this.store.all, c, new Set([b.id]));
        const canSwap = any || (this.can('swapToday') && d === todayKey());
        h += '<div class="lockrow" data-id="' + b.id + '"><div><b>' + esc(b.label) + '</b><div class="t">Ice ' + range(b.start, b.end) + ' · rooms ' + range(lo[0], lo[1]) + '</div></div>' +
          '<div>' + ((b.lockers || []).map(i => '<span class="pill">' + esc(c.lockerRooms[i]) + '</span>').join(' ') || '<span class="muted">No room yet</span>') +
          (canSwap && (b.lockers || []).length ? '<form data-form="swap" data-id="' + b.id + '"><label class="sr" for="sf-' + b.id + '">Swap</label><select id="sf-' + b.id + '" name="from">' + b.lockers.map(i => '<option value="' + i + '">' + esc(c.lockerRooms[i]) + '</option>').join('') + '</select> to <select name="to" aria-label="New room">' +
            c.lockerRooms.map((n, i) => b.lockers.includes(i) ? '' : '<option value="' + i + '">' + esc(n) + (used.has(i) ? ' (taken)' : '') + '</option>').join('') + '</select><button type="submit">Swap room</button></form>' : '') + '</div>' +
          '<div>' + (b.checkedIn ? '<span class="pill ok">Checked in</span>' : this.can('checkin') && d === todayKey() ? '<button data-act="checkin" data-id="' + b.id + '">Check in</button>' : '<span class="pill">Not checked in</span>') + '</div></div>';
      }
      if (!rows.length) h += '<p class="muted">No locker rooms in use on this day.</p>';
      return h + '</div><p class="note">The lobby iPad board updates within seconds of any change here.</p>';
    }
    renderBlackouts() {
      const c = this.cfg, list = this.store.all.filter(b => b.kind === 'blackout' && b.status === 'approved' && b.date >= todayKey()).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start);
      let h = this.H(1, 'sec', 'Block off ice or rooms') + '<p class="note">Use this for ice maintenance, tournaments and rooms out of service. Blocked time cannot be requested or booked by anyone. A block-off cannot be placed over existing bookings; move or cancel them first.</p>';
      h += '<form data-form="blackout" class="ucard"><div class="row3"><label>Date<input type="date" name="date" value="' + (this.date >= todayKey() ? this.date : todayKey()) + '" required></label>' +
        '<label>From<select name="start">' + this.timeOptions(c.open + 7 * 60, c.open, c.close - c.step) + '</select></label><label>To<select name="end">' + this.timeOptions(c.open + 9 * 60, c.open + c.step, c.close) + '</select></label>' +
        '<label>Ice<select name="ice"><option value="full">Full sheet</option><option value="1a">Half 1a</option><option value="1b">Half 1b</option><option value="">No ice (rooms only)</option></select></label>' +
        '<label>Reason<select name="reason">' + c.blackoutReasons.map(r => '<option>' + esc(r) + '</option>').join('') + '</select></label><label>Label shown<input name="label" placeholder="e.g. Ice maintenance"></label>' +
        '<label>Repeat weekly<input type="number" name="weeks" min="1" max="20" value="1"></label></div>' +
        '<div class="choices" role="group" aria-label="Rooms to block">' + c.lockerRooms.map((n, i) => '<label><input type="checkbox" name="room" value="' + i + '">' + esc(n) + '</label>').join('') + '</div><div id="bres" role="alert"></div><button class="primary" type="submit">Block it off</button></form>';
      h += '<div class="tblwrap"><table class="tbl"><thead><tr><th>Date</th><th>Time</th><th>What</th><th>Reason</th><th><span class="sr">Remove</span></th></tr></thead><tbody>' +
        (list.length ? list.slice(0, 40).map(b => '<tr><td>' + esc(shortDay(b.date)) + '</td><td>' + range(b.start, b.end) + '</td><td>' + esc([b.ice ? iceName(c, b.ice) : '', (b.lockers || []).map(i => c.lockerRooms[i]).join(', ')].filter(Boolean).join(' + ')) + '</td><td>' + esc(b.label) + (b.notes ? '<br><span class="note">' + esc(b.notes) + '</span>' : '') + '</td><td><button data-act="unblock" data-id="' + b.id + '">Remove</button></td></tr>').join('') : '<tr><td colspan="5" class="muted">No block-offs ahead.</td></tr>') +
        '</tbody></table></div>';
      return h;
    }
    renderUsers() {
      const c = this.cfg, roles = Object.keys(c.roles);
      let h = this.H(1, 'sec', 'Who can do what') + '<p class="note">Role names and lists are set in one place in the module config. A tick means the role has it by default. Per-person switches below add or remove single rights.</p>';
      h += '<div class="tblwrap"><table class="tbl matrix"><thead><tr><th>Permission</th>' + roles.map(r => '<th class="c">' + esc(c.roles[r].label) + '</th>').join('') + '</tr></thead><tbody>' +
        Object.keys(c.caps).map(k => '<tr><td>' + esc(c.caps[k]) + '</td>' + roles.map(r => c.roles[r].caps.includes(k) ? '<td class="c"><span class="yes" aria-label="Yes">✓</span></td>' : '<td class="c"><span class="no" aria-label="No">–</span></td>').join('') + '</tr>').join('') + '</tbody></table></div>';
      h += this.H(1, 'sec', 'Users (' + this.store.data.users.length + ')') + '<p class="note">All demo users are made up. Changes apply on the person’s very next action, without signing out, and each one is logged.</p>';
      for (const u of this.store.data.users) {
        const base = new Set((c.roles[u.role] || { caps: [] }).caps), eff = this.store.caps(u.id), scope = (c.roles[u.role] || {}).scope;
        const open = this.openUser === u.id;
        h += '<details class="ucard" data-user="' + u.id + '"' + (open ? ' open' : '') + '><summary><b>' + esc(u.name) + '</b><span class="pill">' + esc((c.roles[u.role] || {}).label || u.role) + '</span><span class="pill ' + (u.status === 'active' ? 'ok' : u.status === 'invited' ? 'warn' : 'bad') + '">' + esc(u.status === 'active' ? 'Active' : u.status === 'invited' ? 'Invited' : 'Switched off') + '</span>' + (u.team || u.program ? '<span class="muted">' + esc(u.team || u.program) + '</span>' : '') + ((u.grants || []).length + (u.revokes || []).length ? '<span class="pill warn">' + ((u.grants || []).length + (u.revokes || []).length) + ' custom</span>' : '') + '</summary>' +
          '<form data-form="user" data-id="' + u.id + '" class="row3"><label>Role<select name="role">' + roles.map(r => '<option value="' + r + '"' + (r === u.role ? ' selected' : '') + '>' + esc(c.roles[r].label) + '</option>').join('') + '</select></label>' +
          '<label>Program<select name="program"><option value="">None</option>' + c.programs.map(p => '<option' + (p === u.program ? ' selected' : '') + '>' + esc(p) + '</option>').join('') + '</select></label>' +
          '<label>Team<input name="team" value="' + esc(u.team || '') + '"' + (scope === 'team' ? '' : ' placeholder="Coach only"') + '></label><button type="submit">Save</button>' +
          (u.status === 'active' ? '<button type="button" class="danger" data-act="ustatus" data-id="' + u.id + '" data-s="off">Switch off</button>' : '<button type="button" data-act="ustatus" data-id="' + u.id + '" data-s="active">' + (u.status === 'invited' ? 'Mark accepted (demo)' : 'Switch back on') + '</button>') + '</form>' +
          '<fieldset><legend>Permissions for this person</legend><div class="caps">' + Object.keys(c.caps).map(k => '<label><input type="checkbox" data-cap="' + k + '" data-user="' + u.id + '"' + (eff.has(k) || (u.status !== 'active' && (base.has(k) || (u.grants || []).includes(k)) && !(u.revokes || []).includes(k)) ? ' checked' : '') + '>' + esc(c.caps[k]) + ((u.grants || []).includes(k) ? '<span class="chg">added</span>' : (u.revokes || []).includes(k) ? '<span class="chg">removed</span>' : '') + '</label>').join('') + '</div></fieldset></details>';
      }
      h += '<form data-form="invite" class="ucard">' + this.H(2, '', 'Invite a demo user') + '<p class="note">Demo only. Nothing is sent. Use made-up names.</p><div class="row3"><label>Name<input name="name" required placeholder="Lee Example"></label><label>Email<input name="email" type="email" placeholder="lee@example.com"></label>' +
        '<label>Role<select name="role">' + roles.map(r => '<option value="' + r + '">' + esc(c.roles[r].label) + '</option>').join('') + '</select></label><label>Program<select name="program"><option value="">None</option>' + c.programs.map(p => '<option>' + esc(p) + '</option>').join('') + '</select></label><label>Team<input name="team"></label><button class="primary" type="submit">Invite</button></div></form>';
      return h;
    }
    renderAudit() {
      const a = this.store.data.audit, f = this.af;
      const rows = a.filter(e => (f.result === 'all' || e.result === f.result) && (f.who === 'all' || e.who === f.who));
      const users = [...new Map(a.map(e => [e.who, e.whoName])).entries()];
      let h = this.H(1, 'sec', 'Audit log') + '<p class="note">Every change and every refused or blocked attempt, newest first: who, what, when (' + esc(this.cfg.zoneLabel) + '), and the before and after. ' + (this.can('undo') ? 'Undo puts things back through the same clash check.' : '') + '</p>';
      h += '<div class="filters"><label>Result<select name="af-result">' + [['all', 'All'], ['ok', 'Done'], ['refused', 'Not allowed'], ['blocked', 'Blocked by clash check']].map(([v, t]) => '<option value="' + v + '"' + (v === f.result ? ' selected' : '') + '>' + t + '</option>').join('') + '</select></label>' +
        '<label>Who<select name="af-who"><option value="all">Everyone</option>' + users.map(([id, n]) => '<option value="' + esc(id) + '"' + (id === f.who ? ' selected' : '') + '>' + esc(n) + '</option>').join('') + '</select></label></div>';
      h += '<div class="tblwrap"><table class="tbl audit"><thead><tr><th>When</th><th>Who</th><th>Action</th><th>Result</th><th>Details</th><th><span class="sr">Undo</span></th></tr></thead><tbody>';
      for (const e of rows.slice(0, 80)) {
        const res = e.result === 'ok' ? '<span class="pill ok">Done</span>' : e.result === 'refused' ? '<span class="pill bad">Not allowed</span>' : '<span class="pill warn">Blocked</span>';
        const canUndo = this.can('undo') && e.result === 'ok' && e.before && !e.undone && e.op !== 'undo' && e.op !== 'reset';
        h += '<tr data-entry="' + e.id + '"' + (e.undone ? ' class="undone"' : '') + '><td>' + esc(stamp(e.at)) + '</td><td>' + esc(e.whoName) + '<br><span class="note">' + esc((this.cfg.roles[e.role] || {}).label || e.role) + '</span></td><td>' + esc(OP_LABEL[e.op] || e.op) + '</td><td>' + res + (e.undone ? ' <span class="pill">Undone</span>' : '') + '</td>' +
          '<td>' + esc(e.summary) + (e.reason ? '<br><span class="note">' + esc(e.reason) + '</span>' : '') + (e.before ? '<details><summary class="note">Before and after</summary><pre class="note" style="white-space:pre-wrap;max-width:40rem">' + esc(this.diffText(e)) + '</pre></details>' : '') + '</td>' +
          '<td>' + (canUndo ? '<button data-act="undo" data-e="' + e.id + '">Undo</button>' : '') + '</td></tr>';
      }
      if (!rows.length) h += '<tr><td colspan="6" class="muted">Nothing logged yet.</td></tr>';
      return h + '</tbody></table></div>';
    }
    diffText(e) {
      const c = this.cfg, line = b => shortDay(b.date) + ' ' + range(b.start, b.end) + ' ' + (b.ice ? iceShort(b.ice) : 'rooms') + ', ' + b.status + ((b.lockers || []).length ? ', ' + b.lockers.map(i => 'LR' + (i + 1)).join('+') : '') + (b.checkedIn ? ', checked in' : '');
      const out = [];
      const bb = (e.before.bookings || []), ab = (e.after && e.after.bookings || []);
      const ids = [...new Set(bb.map(b => b.id).concat(ab.map(b => b.id)))].slice(0, 6);
      ids.forEach(id => { const x = bb.find(b => b.id === id), y = ab.find(b => b.id === id); out.push((x || y).label + ': ' + (x ? line(x) : '(new)') + '  →  ' + (y ? line(y) : '(removed)')); });
      if (ids.length < [...new Set(bb.map(b => b.id).concat(ab.map(b => b.id)))].length) out.push('…and more dates');
      (e.before.users || []).concat((e.after && e.after.users || []).filter(u => !(e.before.users || []).some(x => x.id === u.id))).forEach(u => {
        const x = (e.before.users || []).find(v => v.id === u.id), y = (e.after.users || []).find(v => v.id === u.id);
        const s = v => v ? v.role + ', ' + v.status + (v.grants.length ? ', +' + v.grants.join('+') : '') + (v.revokes.length ? ', -' + v.revokes.join('-') : '') : '(none)';
        out.push(u.name + ': ' + s(x) + '  →  ' + s(y));
      });
      if (e.before.settings) out.push('Rates and settings changed');
      if (e.before.changes || (e.after && e.after.changes)) out.push('Change request: ' + ((e.before.changes || [])[0] || {}).status + ' → ' + (((e.after || {}).changes || [])[0] || {}).status);
      return out.join('\n') || '—';
    }
    renderSettings() {
      const s = this.store.settings;
      let h = this.H(1, 'sec', 'Rates and rental types') + '<p class="note">Sample rates, not Civic Center prices. “Self-book” types show on the public request form. “Staff only” types are hidden there, and the data layer refuses them from anyone who cannot add bookings.</p>';
      h += '<form data-form="rates"><div class="tblwrap"><table class="tbl"><thead><tr><th>Rental type</th><th>Full sheet per hour</th><th>Half ice per hour</th><th>Who can book it</th></tr></thead><tbody>' +
        s.renterTypes.map(t => '<tr><td>' + esc(t.label) + '</td><td><input type="number" min="0" step="5" name="full-' + t.id + '" value="' + t.full + '" aria-label="' + esc(t.label) + ' full sheet rate"></td><td><input type="number" min="0" step="5" name="half-' + t.id + '" value="' + t.half + '" aria-label="' + esc(t.label) + ' half ice rate"></td>' +
          '<td><select name="booking-' + t.id + '" aria-label="' + esc(t.label) + ' booking"><option value="self"' + (t.booking === 'self' ? ' selected' : '') + '>Self-book (public request form)</option><option value="staff"' + (t.booking === 'staff' ? ' selected' : '') + '>Staff only</option></select></td></tr>').join('') +
        '</tbody></table></div><div class="row3"><label>' + esc(this.cfg.gatheringRoom.name) + ' per hour<input type="number" min="0" name="roomRate" value="' + s.roomRate + '"></label><button class="primary" type="submit">Save rates and settings</button></div></form>';
      return h;
    }
    renderApp() {
      const p = this.store.data.push.slice(0, 12);
      return this.H(1, 'sec', 'Smart rink companion app (stub)') + '<p class="note">This shows where updates would go in a future phone app for coaches, renters and staff. It is a stub: nothing is sent, and no app exists yet. Each approved change, move, cancel or room swap adds a line here.</p>' +
        '<div class="phone" aria-label="Companion app preview"><b>Rink updates</b><ul>' + (p.length ? p.map(x => '<li><b>' + esc(x.audience) + '</b><br>' + esc(x.text) + '<br><span class="note">' + esc(stamp(x.at)) + ' · not sent (stub)</span></li>').join('') : '<li class="muted">No updates yet. Make a change on the schedule.</li>') + '</ul></div>';
    }

    /* ----- Sign-in (two steps) ----- */
    renderSignIn() {
      const s = this.sign, users = this.store.data.users.filter(u => u.role !== 'display');
      const u = this.store.user(s.user || 'u-master');
      return '<div class="rs" part="root"><div class="signin">' + this.H(0, 'rs-title', 'Staff sign-in') +
        '<p class="rs-sub">Two-step sign-in protects the master schedule for every role. Demo only: any password works, and the code is ' + esc(this.cfg.demoStaffCode) + '.</p>' +
        (s.step === 'code'
          ? '<p>Signing in as <b>' + esc(u ? u.name : '') + '</b>.</p><form data-form="code"><label>6-digit code from your authenticator app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required autofocus></label>' + (this.signErr ? '<p class="err" role="alert">' + esc(this.signErr) + '</p>' : '') + '<div class="dlg-foot"><button type="button" class="quiet" data-act="signout">Start over</button><button class="primary" type="submit">Verify and sign in</button></div></form>'
          : '<form data-form="pw"><label>Demo user<span class="hint">All made up. Pick a role to try.</span><select name="user">' + users.map(x => '<option value="' + x.id + '"' + (x.id === (s.user || 'u-master') ? ' selected' : '') + '>' + esc(x.name) + ' · ' + esc((this.cfg.roles[x.role] || {}).label || x.role) + '</option>').join('') + '</select></label>' +
            '<label>Password<input name="pw" type="password" autocomplete="current-password" required></label><div class="dlg-foot"><button class="primary" type="submit">Continue</button></div></form>') +
        '</div></div>';
    }

    /* ----- iPad locker board ----- */
    renderBoard() {
      const c = this.cfg, dev = this.actor;
      if (!dev) {
        return '<div class="board" part="root"><div class="pairbox">' + this.H(0, '', 'Pair this iPad') + '<p>The lobby board shows locker rooms and team names only. A manager pairs it once with the two-step code. Demo code: ' + esc(c.demoStaffCode) + '.</p>' +
          '<form data-form="pair"><label>Code<input name="code" inputmode="numeric" maxlength="6" required></label>' + (this.signErr ? '<p class="err" role="alert">' + esc(this.signErr) + '</p>' : '') + '<div class="dlg-foot" style="background:transparent"><button class="primary" type="submit">Pair this iPad</button></div></form></div></div>';
      }
      if (!this.store.can(dev, 'board')) return '<div class="board" part="root"><div class="pairbox">' + this.H(0, '', 'Board switched off') + '<p>The rink manager has switched this board off. Ask at the front desk.</p></div></div>';
      const d = todayKey(), nm = nowMin();
      const items = this.store.bookingsFor(dev).filter(b => b.date === d && b.status === 'approved').sort((a, b) => a.start - b.start);
      const ice = items.filter(b => b.kind !== 'blackout' && b.ice);
      const onIce = ice.filter(b => b.start <= nm && nm < b.end);
      const nextIce = ice.find(b => b.start > nm);
      const label = b => b.kind === 'private' ? 'Private rental' : b.label;
      let h = '<div class="board" part="root"><div class="board-top">' + this.H(0, '', 'Locker rooms') + '<div><span class="clock">' + fmt(nm) + '</span> <span>' + esc(dayName(d)) + '</span></div></div>';
      h += '<p class="onice">' + (onIce.length ? 'On the ice now: ' + onIce.map(b => '<b>' + esc(label(b)) + '</b> (' + esc(iceShort(b.ice)) + ', until ' + fmt(b.end) + ')').join(' and ') + '.' : 'Ice is clear right now.') + (nextIce ? ' Next on: <b>' + esc(label(nextIce)) + '</b> at ' + fmt(nextIce.start) + '.' : '') + '</p><div class="tiles">';
      c.lockerRooms.forEach((name, i) => {
        const mine = items.filter(b => (b.lockers || []).includes(i));
        const out = mine.find(b => b.kind === 'blackout' && b.start <= nm && nm < b.end);
        const now = mine.find(b => b.kind !== 'blackout' && (() => { const o = Engine.lockOcc(b, c); return o[0] <= nm && nm < o[1]; })());
        const next = mine.find(b => b.kind !== 'blackout' && Engine.lockOcc(b, c)[0] > nm);
        h += '<section class="tile' + (now ? ' busy' : '') + (out ? ' out' : '') + '" aria-label="' + esc(name) + '">' + this.H(1, '', esc(name)) + '<div class="num" aria-hidden="true">' + (i + 1) + '</div>' +
          (out ? '<div class="who">Out of service</div><div class="when">Until ' + fmt(out.end) + '.</div>' : now ? '<div class="who">' + esc(label(now)) + '</div><div class="when">On ice ' + range(now.start, now.end) + ' · ' + esc(iceShort(now.ice)) + '. Room until ' + fmt(Engine.lockOcc(now, c)[1]) + '.</div>' : '<div class="who">Free now</div>') +
          '<div class="next">' + (next ? 'Next: ' + esc(label(next)) + ', room from ' + fmt(Engine.lockOcc(next, c)[0]) : 'Nothing else today') + '</div></section>';
      });
      return h + '</div><p class="board-foot">Team names only. Updates within seconds of any change, and on its own every 30 seconds.</p></div>';
    }

    /* ----- Dialog helpers ----- */
    openDialog(html) { this.$dlg.innerHTML = '<div class="dlg">' + html + '</div>'; if (!this.$dlg.open) this.$dlg.showModal(); const f = this.$dlg.querySelector('[autofocus]'); if (f) f.focus(); }
    closeDialog() { if (this.$dlg.open) this.$dlg.close(); this.$dlg.innerHTML = ''; }
    head(t) { return '<div class="dlg-head"><h2 id="dlg-title">' + t + '</h2><button type="button" class="quiet" data-act="close" aria-label="Close">Close</button></div>'; }
    timeOptions(sel, from, to) { let o = ''; for (let m = from; m <= to; m += this.cfg.step) o += '<option value="' + m + '"' + (m === sel ? ' selected' : '') + '>' + fmt(m) + '</option>'; return o; }
    lockerChecks(b, picked, ignore) {
      const used = Engine.usedLockers(b, this.store.all, this.cfg, ignore);
      const free = this.cfg.lockerRooms.map((_, i) => i).filter(i => !used.has(i));
      return '<div class="choices" role="group" aria-label="Locker rooms">' + this.cfg.lockerRooms.map((n, i) => {
        const u = used.get(i);
        const who = u ? (u.kind === 'blackout' ? 'out of service (' + u.label + ')' : u.label) : '';
        return '<label><input type="checkbox" name="room" value="' + i + '"' + (picked.includes(i) && !u ? ' checked' : '') + (u ? ' disabled aria-describedby="room-note-' + i + '"' : '') + '>' + esc(n) +
          (u ? ' <span class="hint" id="room-note-' + i + '">Taken ' + range(...Engine.lockOcc(u, this.cfg)) + ' by ' + esc(who) + (free.length ? '. Try ' + esc(this.cfg.lockerRooms[free[0]]) + '.' : '') + '</span>' : '') + '</label>';
      }).join('') + '</div>';
    }

    /* ----- Request form (renter, club, coach) and Add booking (staff) ----- */
    openReq(o) {
      const c = this.cfg, st = this.creating;
      let date = o.date || this.date; if (date < todayKey()) date = todayKey();
      let start = o.start, ice = o.ice || 'full';
      if (start == null) {
        for (let i = 0; i < 14 && start == null; i++) { const w = this.futureOpen(addDays(date, i), 'full', c.defaultLength); if (w.length) { date = addDays(date, i); start = w[0][0]; } }
        if (start == null) start = c.open;
      }
      start = Math.min(start, c.close - c.defaultLength);
      if (ice !== 'full') {
        const t = { id: '_', date, start: +start, end: +start + c.defaultLength, ice: 'full' };
        if (!Engine.conflicts(t, this.store.all, c).length && o.fromCell) ice = 'full';
      }
      let saved = st ? {} : (JSON.parse(localStorage.getItem('rink-schedule-renter') || 'null') || {});
      const me = this.console ? this.store.user(this.actor) : null;
      if (me && !st) saved = { name: me.name, email: me.email, group: me.team || '', renterType: 'youth', lockers: 1 };
      const types = this.store.renterTypes().filter(r => st || r.booking !== 'staff');
      const rtOpts = types.map(r => '<option value="' + r.id + '"' + (saved.renterType === r.id ? ' selected' : '') + '>' + esc(r.label) + (r.booking === 'staff' ? ' (staff only)' : '') + '</option>').join('');
      const actOpts = c.activities.map(a => '<option' + (saved.activity === a ? ' selected' : '') + '>' + esc(a) + '</option>').join('');
      const lenOpts = c.lengths.map(l => '<option value="' + l + '"' + (l === c.defaultLength ? ' selected' : '') + '>' + (l % 60 ? (l / 60).toFixed(2).replace(/0$/, '') : l / 60) + ' hr (' + l + ' min)</option>').join('');
      const iceR = ['full', '1a', '1b'].map(v => '<label><input type="radio" name="ice" value="' + v + '"' + (v === ice ? ' checked' : '') + '>' + esc(iceName(c, v)) + '</label>').join('');
      let h = this.head(st ? 'Add a booking' : 'Request ice time') + '<form data-form="req" novalidate>';
      if (!st) h += '<p class="note" style="margin:0">About 2 minutes. Nothing is booked or charged until staff approve.' + (saved.name && !me ? ' Your details are filled in from your last request on this device. <button type="button" class="quiet" data-act="forget">Clear them</button>' : '') + '</p>';
      h += '<fieldset><legend><span class="step" aria-hidden="true">1</span>When and which ice</legend><div class="row">' +
        '<label>Date<input type="date" name="date" value="' + date + '" min="' + todayKey() + '" required></label>' +
        '<label>Start<select name="start">' + this.timeOptions(+start, c.open, c.close - Math.min(...c.lengths)) + '</select></label>' +
        '<label>Length<select name="len">' + lenOpts + '</select></label></div>' +
        '<div class="choices" role="radiogroup" aria-label="Ice">' + iceR + '</div><div id="avail" aria-live="polite"></div></fieldset>';
      h += '<fieldset><legend><span class="step" aria-hidden="true">2</span>Repeat</legend><div class="row">' +
        '<label>Repeats<select name="rep"><option value="none">Just this date</option><option value="weeks">Every week</option><option value="days">Every few days</option></select></label>' +
        '<label id="every-wrap" hidden>Every<select name="every">' + [1, 2, 3, 4, 5, 6, 7].map(n => '<option>' + n + '</option>').join('') + '</select><span class="hint" id="every-unit">weeks</span></label>' +
        '<label id="end-wrap" hidden>Ends<select name="endType"><option value="on">On a date</option><option value="after">After a number of times</option></select></label>' +
        '<label id="until-wrap" hidden>Last date<input type="date" name="until" value="' + addDays(date, 56) + '"></label>' +
        '<label id="count-wrap" hidden>Times<input type="number" name="count" min="2" max="40" value="8"></label></div><div id="series" aria-live="polite"></div></fieldset>';
      h += '<fieldset><legend><span class="step" aria-hidden="true">3</span>Rooms</legend>';
      if (st) h += '<p class="hint">Locker rooms for this booking. Rooms that are taken at this time are greyed out.</p><div id="roompick"></div>';
      else h += '<div class="choices" role="radiogroup" aria-label="Locker rooms needed">' + [0, 1, 2].map(n => '<label><input type="radio" name="lockers" value="' + n + '"' + (n === (saved.lockers != null ? saved.lockers : 1) ? ' checked' : '') + '>' + (n ? n + ' locker room' + (n > 1 ? 's' : '') : 'No locker room') + '</label>').join('') + '</div><p class="hint" id="lockinfo"></p>';
      h += '<div class="row"><label>' + esc(c.gatheringRoom.name) + '<select name="gwhen"><option value="none">Not needed</option><option value="before">Before the ice</option><option value="during">During the ice</option><option value="after">After the ice</option></select></label>' +
        '<label>For how long<select name="ghours"><option value="1">1 hour</option><option value="2">2 hours</option></select></label></div></fieldset>';
      h += '<fieldset><legend><span class="step" aria-hidden="true">4</span>About your group</legend><div class="row">' +
        '<label>Who is renting<select name="renterType">' + rtOpts + '</select></label>' +
        '<label>' + (st ? 'Name on schedule' : 'Team or group name') + '<span class="hint">Shown on the public schedule. Private events show as “Private rental”.</span><input name="group" autocomplete="organization" value="' + esc(saved.group || '') + '"' + (me && me.team ? ' readonly' : '') + ' required></label></div><div class="row">' +
        '<label>Activity<select name="activity">' + actOpts + '</select></label>' +
        '<label>How many skaters<input type="number" name="skaters" min="1" max="200" inputmode="numeric" value="' + esc(saved.skaters || '') + '"' + (st ? '' : ' required') + '></label></div>' +
        '<label>Notes for staff<span class="hint">Optional. Please don’t list players’ names.</span><textarea name="notes"></textarea></label></fieldset>';
      h += '<fieldset><legend><span class="step" aria-hidden="true">5</span>' + (st ? 'Contact (optional)' : 'How staff reach you') + '</legend><p class="hint">Only rink staff see this.</p><div class="row">' +
        '<label>Your name<input name="name" autocomplete="name" value="' + esc(saved.name || '') + '"' + (st ? '' : ' required') + '></label>' +
        '<label>Phone<input name="phone" type="tel" autocomplete="tel" value="' + esc(saved.phone || '') + '"></label>' +
        '<label>Email<input name="email" type="email" autocomplete="email" value="' + esc(saved.email || '') + '"></label></div></fieldset>';
      h += '<section class="price" id="price" aria-live="polite" aria-label="Price before you send"></section><div id="formerr" role="alert"></div>' +
        '<div class="dlg-foot"><button type="button" data-act="close">Cancel</button><button class="primary" type="submit" id="send">' + (st ? 'Save booking' : 'Send request') + '</button></div></form>';
      this.openDialog(h);
      this.updateReq();
    }
    readReq() {
      const f = this.$dlg.querySelector('form[data-form=req]'); if (!f) return null;
      const v = n => { const el = f.elements[n]; return el ? (el.value != null ? el.value : '') : ''; };
      const radio = n => { const el = f.querySelector('input[name=' + n + ']:checked'); return el ? el.value : null; };
      const start = +v('start'), len = +v('len');
      return {
        date: v('date'), start, end: start + len, len, ice: radio('ice') || 'full', rep: v('rep'), every: +v('every') || 1, endType: v('endType'), until: v('until'), count: Math.min(40, Math.max(2, +v('count') || 2)),
        lockers: this.creating ? null : +(radio('lockers') || 0), rooms: [...f.querySelectorAll('input[name=room]:checked')].map(x => +x.value),
        gwhen: v('gwhen'), ghours: +v('ghours') || 1, renterType: v('renterType'), group: v('group').trim(), activity: v('activity'), skaters: v('skaters'), notes: v('notes').trim(),
        name: v('name').trim(), phone: v('phone').trim(), email: v('email').trim()
      };
    }
    reqDates(s) {
      if (!s.date) return [];
      if (s.rep === 'none') return [s.date];
      const stepD = s.rep === 'weeks' ? 7 * s.every : s.every, out = [];
      for (let d = s.date, i = 0; i < 40; i++, d = addDays(d, stepD)) {
        if (s.endType === 'after' ? i >= s.count : d > s.until) break;
        out.push(d);
      }
      return out;
    }
    reqCandidates(s, sid) {
      const kind = s.renterType === 'private' ? 'private' : 'team', st = this.creating;
      return this.reqDates(s).map(d => ({
        id: 'b' + uid(), seriesId: sid || 'tmp', date: d, start: s.start, end: s.end, ice: s.ice, label: s.group || (kind === 'private' ? 'Private rental' : 'New booking'),
        kind, status: st ? 'approved' : 'requested', lockersNeeded: st ? s.rooms.length : s.lockers, lockers: st ? s.rooms.slice() : [],
        renterType: s.renterType, activity: s.activity, skaters: s.skaters ? +s.skaters : null, gathering: s.gwhen !== 'none' ? { when: s.gwhen, hours: s.ghours } : null,
        contact: { name: s.name, phone: s.phone, email: s.email }, notes: s.notes, source: st ? 'staff' : 'request', team: s.group
      }));
    }
    judge(c) {
      const cfg = this.cfg, list = this.store.all;
      const cl = Engine.conflicts(c, list, cfg);
      const reasons = cl.map(x => Engine.explain(x, cfg));
      if (!this.creating && c.lockersNeeded) {
        const cap = Engine.lockerCapacity(c, list, cfg);
        if (cap < c.lockersNeeded) { const o = Engine.lockOcc(c, cfg); reasons.push('Only ' + cap + ' locker room' + (cap === 1 ? ' is' : 's are') + ' free ' + range(o[0], o[1]) + '. Ask for ' + (cap ? cap : 'no') + ' room' + (cap === 1 ? '' : 's') + ', or pick another time.'); }
      }
      if (this.creating && cl.some(x => x.type === 'locker')) {
        const free = Engine.freeLockers(c, list, cfg).filter(r => !c.lockers.includes(r));
        if (free.length) reasons.push('Try ' + cfg.lockerRooms[free[0]] + '.');
      }
      if (c.start < cfg.open || c.end > cfg.close) reasons.push('The rink is open ' + range(cfg.open, cfg.close) + '.');
      if (c.date < todayKey() || (c.date === todayKey() && c.start < nowMin())) reasons.push('That time has already passed.');
      return reasons;
    }
    updateReq() {
      const s = this.readReq(); if (!s) return;
      const $ = id => this.$dlg.querySelector('#' + id), cfg = this.cfg;
      $('every-wrap').hidden = s.rep === 'none'; $('end-wrap').hidden = s.rep === 'none';
      $('until-wrap').hidden = s.rep === 'none' || s.endType !== 'on'; $('count-wrap').hidden = s.rep === 'none' || s.endType !== 'after';
      $('every-unit').textContent = s.rep === 'days' ? 'days' : 'weeks';
      const cands = this.reqCandidates(s);
      if (this.creating) {
        const rp = $('roompick'); const first = cands[0] || { date: s.date, start: s.start, end: s.end, lockers: [] };
        rp.innerHTML = this.lockerChecks(Object.assign({ id: '_' }, first), s.rooms);
        const want = [...rp.querySelectorAll('input[name=room]:checked')].map(x => +x.value);
        cands.forEach(c => { c.lockers = this.store.allocate(c, want, want.length, this.store.all) || want.slice(); c.lockersNeeded = want.length; });
      }
      const first = cands[0];
      const av = $('avail');
      if (!first) { av.innerHTML = '<div class="status bad">Pick a date.</div>'; this._cands = []; }
      else {
        const why = this.judge(first);
        if (!why.length) av.innerHTML = '<div class="status ok"><b>Open.</b> ' + esc(iceName(cfg, s.ice)) + ', ' + esc(dayName(first.date)) + ', ' + range(s.start, s.end) + '.</div>';
        else {
          const near = Engine.nearestOpen(first, this.store.all, cfg);
          av.innerHTML = '<div class="status bad"><b>Not open.</b> ' + why.map(esc).join(' ') + (near != null ? '<br>Nearest open time for the same length: <b>' + range(near, near + s.len) + '</b>. <button type="button" data-act="usestart" data-s="' + near + '">Use ' + fmt(near) + '</button>' : '<br>No open time that day for this length. Try another day or half ice.') + '</div>';
        }
      }
      const judged = cands.map(c => ({ c, why: this.judge(c) }));
      this._judged = judged;
      const okN = judged.filter(j => !j.why.length).length;
      const se = $('series');
      if (s.rep === 'none') se.innerHTML = '';
      else se.innerHTML = '<div class="status ' + (okN === judged.length ? 'ok' : 'info') + '"><b>' + okN + ' of ' + judged.length + ' dates are open.</b>' + (okN < judged.length ? ' Dates that clash are left out. The rest are sent together.' : '') +
        '<ul class="dates">' + judged.map(j => '<li' + (j.why.length ? ' class="x" title="' + esc(j.why.join(' ')) + '"' : '') + '>' + esc(shortDay(j.c.date)) + (j.why.length ? ' (clash)' : '') + '</li>').join('') + '</ul>' +
        (judged.filter(j => j.why.length).slice(0, 3).map(j => '<p class="note" style="margin:.3rem 0 0">' + esc(dayName(j.c.date, { month: 'short', day: 'numeric' })) + ': ' + esc(j.why[0]) + '</p>').join('')) + '</div>';
      if (!this.creating && first) {
        const cap = Engine.lockerCapacity(first, this.store.all, cfg);
        $('lockinfo').textContent = cap + ' of ' + cfg.lockerRooms.length + ' locker rooms are free at that time. Staff assign the rooms to this booking when they approve it.';
      }
      const r = this.rt(s.renterType), rate = s.ice === 'full' ? r.full : r.half, hrs = s.len / 60, rr = this.store.settings.roomRate;
      const room = s.gwhen !== 'none' ? s.ghours * rr : 0;
      const nLock = this.creating ? s.rooms.length : s.lockers;
      const per = rate * hrs + room, n = Math.max(okN, 0);
      $('price').innerHTML = '<h3>Price before you send</h3><table><tbody>' +
        '<tr><td>Ice: ' + esc(iceName(cfg, s.ice)) + ', ' + hrs + ' hr at ' + money(rate) + '/hr (' + esc(r.label.toLowerCase()) + ')</td><td>' + money(rate * hrs) + '</td></tr>' +
        (room ? '<tr><td>' + esc(cfg.gatheringRoom.name) + ', ' + s.ghours + ' hr at ' + money(rr) + '/hr</td><td>' + money(room) + '</td></tr>' : '') +
        '<tr><td>Locker rooms (' + nLock + ')</td><td>Included</td></tr>' +
        '<tr><td>' + esc(cfg.buffers.postLabel) + ' after your time</td><td>Included</td></tr>' +
        (n > 1 ? '<tr><td>Per date</td><td>' + money(per) + '</td></tr><tr><td>Dates</td><td>x ' + n + '</td></tr>' : '') +
        '<tr class="total"><td>Total' + (n > 1 ? ' for ' + n + ' dates' : '') + '</td><td data-total>' + money(per * n) + '</td></tr></tbody></table>' +
        '<p class="note" style="margin:.4rem 0 0">No other fees. ' + esc(cfg.ratesNote) + '</p>';
    }
    submitReq() {
      const s = this.readReq(), errs = [], st = this.creating;
      if (!s.group) errs.push(st ? 'Add a name for the schedule.' : 'Add your team or group name.');
      if (!st) {
        if (!s.skaters || +s.skaters < 1) errs.push('Add how many skaters.');
        if (!s.name) errs.push('Add your name.');
        if (!s.phone && !s.email) errs.push('Add a phone number or email so staff can reach you.');
      }
      const ok = (this._judged || []).filter(j => !j.why.length).map(j => j.c);
      if (!ok.length) errs.push('None of the dates are open. Pick the nearest open time shown above.');
      const fe = this.$dlg.querySelector('#formerr');
      if (errs.length) { fe.innerHTML = '<div class="status bad"><b>Before you send:</b><ul>' + errs.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>'; fe.scrollIntoView({ block: 'nearest' }); return; }
      const sid = (st ? 's-' : 'r-') + uid();
      const ref = st ? null : 'R-' + (this.store.data.nextRef++);
      ok.forEach(c => { c.seriesId = sid; if (ref) c.ref = ref; });
      if (st) {
        const list = this.store.all.slice();
        for (const c of ok) { const pick = this.store.allocate(c, s.rooms, s.rooms.length, list); if (!pick) { fe.innerHTML = '<div class="status bad">Not enough free locker rooms on ' + esc(dayName(c.date)) + '.</div>'; return; } c.lockers = pick; list.push(c); }
      }
      const res = this.store.perform(this.actor, st ? 'create' : 'request', { items: ok });
      if (!res.ok) { fe.innerHTML = '<div class="status bad">' + (res.refused ? this.refusedHtml(res) : res.problems && res.problems.length ? res.problems.map(p => esc(this.judge(p.item).join(' ') || 'That time is no longer open.')).join('<br>') : esc(res.reason)) + '</div>'; return; }
      if (!st) {
        if (!this.console) localStorage.setItem('rink-schedule-renter', JSON.stringify({ group: s.group, renterType: s.renterType, activity: s.activity, skaters: s.skaters, name: s.name, phone: s.phone, email: s.email, lockers: s.lockers }));
        this.store.note({ to: s.email || s.phone, subject: 'Request received ' + ref, text: 'We got your request for ' + plural(ok.length, 'date') + ' starting ' + dayName(ok[0].date) + ', ' + range(s.start, s.end) + '. It is held as Requested until staff review it.' });
        this.store.commit();
        const p = ok[0], tot = this.$dlg.querySelector('[data-total]').textContent;
        this.openDialog(this.head('Request sent') + '<p>Your reference</p><p class="done-ref" data-ref>' + ref + '</p>' +
          '<div class="status ok">Your time' + (ok.length > 1 ? 's show' : ' shows') + ' as <b>Requested</b> on the schedule. Nothing is booked or charged until staff approve it.</div>' +
          '<ul><li>' + esc(iceName(this.cfg, p.ice)) + ', ' + range(p.start, p.end) + '</li><li>' + ok.map(c => esc(shortDay(c.date))).join(', ') + '</li><li>' + (p.lockersNeeded ? plural(p.lockersNeeded, 'locker room') + ', assigned by staff when they approve' : 'No locker room') + '</li><li>Price shown: ' + esc(tot) + '</li></ul>' +
          '<p>What happens next: staff check the request, assign your locker room' + (p.lockersNeeded > 1 ? 's' : '') + ', and reply by ' + (s.email ? 'email' : 'phone') + '.</p><div class="dlg-foot"><button class="primary" data-act="close" autofocus>Done</button></div>');
        this.announce('Request sent. Reference ' + ref);
      } else {
        this.closeDialog(); this.toast('ok', 'Booked: ' + esc(s.group) + ', ' + plural(ok.length, 'date') + '.'); this.date = ok[0].date; this.render();
      }
    }

    /* ----- Approve, decline, details, move ----- */
    openApprove(sid) {
      const g = this.store.series(sid).filter(b => b.status === 'requested'); if (!g.length) return;
      const b = g[0], auto = Engine.freeLockers(b, this.store.all, this.cfg).slice(0, b.lockersNeeded);
      this.openDialog(this.head('Approve ' + esc(b.label)) + '<p>' + (g.length > 1 ? g.length + ' dates, first on ' : '') + esc(dayName(b.date)) + ', ' + range(b.start, b.end) + ', ' + esc(iceName(this.cfg, b.ice)) + '.</p>' +
        '<form data-form="approve" data-s="' + esc(sid) + '"><fieldset><legend>Locker rooms for this booking</legend><p class="hint">They asked for ' + b.lockersNeeded + '. We picked free rooms for you. Rooms taken at this time are greyed out.' + (g.length > 1 ? ' On other dates we keep these rooms when free, or pick another free room.' : '') + '</p>' + this.lockerChecks(b, auto) + '</fieldset>' +
        '<div id="dres" role="alert"></div><div class="dlg-foot"><button type="button" data-act="close">Cancel</button><button class="primary" type="submit" autofocus>Approve ' + (g.length > 1 ? 'all ' + g.length + ' dates' : '') + '</button></div></form>');
    }
    doApprove(sid, rooms) {
      const r = this.store.perform(this.actor, 'approve', { seriesId: sid, rooms });
      const out = this.$dlg.querySelector('#dres');
      if (!r.ok) { if (out) out.innerHTML = '<div class="status bad">' + this.refusedHtml(r) + '</div>'; return; }
      this.closeDialog();
      this.toast('ok', 'Approved ' + esc(r.label) + ' (' + plural(r.count, 'date') + '). Rooms: ' + esc(r.roomsTxt) + '. The public schedule and locker board now show it.');
      this.render(); this.announce('Approved');
    }
    openDecline(sid) {
      const g = this.store.series(sid).filter(b => b.status === 'requested'); if (!g.length) return;
      const chips = ['That time is held for a rink program.', 'We need at least a week of notice for this.', 'Half ice is not available for this activity.'];
      this.openDialog(this.head('Decline ' + esc(g[0].label)) + '<form data-form="decline" novalidate data-s="' + esc(sid) + '"><label>Reason the renter will see<span class="hint">Required. Be specific so they can rebook.</span><textarea name="reason" required aria-required="true" autofocus></textarea></label>' +
        '<div class="choices">' + chips.map(c => '<button type="button" data-act="chip" data-t="' + esc(c) + '">' + esc(c) + '</button>').join('') + '</div><div id="dres" role="alert"></div>' +
        '<div class="dlg-foot"><button type="button" data-act="close">Cancel</button><button class="primary danger" type="submit">Decline request</button></div></form>');
    }
    doDecline(sid, reason) {
      if (!reason.trim()) { this.$dlg.querySelector('#dres').innerHTML = '<p class="err">Add a reason first.</p>'; return; }
      const r = this.store.perform(this.actor, 'decline', { seriesId: sid, reason });
      if (!r.ok) { this.$dlg.querySelector('#dres').innerHTML = '<div class="status bad">' + this.refusedHtml(r) + '</div>'; return; }
      this.closeDialog();
      this.toast('info', 'Declined ' + esc(r.label) + '. The renter notice includes your reason. The time is open again.'); this.render();
    }
    openDetail(id, note) {
      const full = this.store.byId(id); if (!full) return;
      const b = this.list().find(x => x.id === id) || full;
      const c = this.cfg, sees = this.store.sees(this.actor, full), mine = this.store.mine(this.actor, full);
      const ser = this.store.series(b.seriesId).filter(x => Engine.live(x) && x.date >= todayKey());
      const today = b.date === todayKey(), past = b.date < todayKey();
      let h = this.head(esc(this.label(b))) + (note ? '<div class="status ' + note.kind + '" role="alert">' + note.html + '</div>' : '') +
        '<div class="req" style="border-color:' + (b.status === 'requested' ? 'var(--_held-ink)' : 'var(--_line)') + '"><dl>' +
        '<dt>Status</dt><dd>' + (b.kind === 'blackout' ? 'Blocked off' : b.status === 'requested' ? 'Requested, waiting for staff' : b.status === 'approved' ? 'Approved' + (b.checkedIn ? ', checked in' : '') : esc(b.status)) + '</dd>' +
        '<dt>When</dt><dd>' + esc(dayName(b.date)) + ', ' + range(b.start, b.end) + (b.kind === 'blackout' ? '' : ' + ' + c.buffers.post + ' min ' + esc(c.buffers.postLabel.toLowerCase())) + '</dd>' +
        '<dt>Ice</dt><dd>' + esc(iceName(c, b.ice)) + '</dd>';
      if (sees) {
        const p = this.priceOf(full);
        h += '<dt>Locker rooms</dt><dd>' + ((full.lockers || []).length ? full.lockers.map(i => esc(c.lockerRooms[i])).join(', ') + ' (' + range(...Engine.lockOcc(full, c)) + ')' : (full.lockersNeeded ? full.lockersNeeded + ' needed, not yet assigned' : 'None')) + '</dd>' +
          (full.gathering ? '<dt>' + esc(c.gatheringRoom.name) + '</dt><dd>' + full.gathering.hours + ' hr ' + full.gathering.when + '</dd>' : '') +
          (full.kind === 'blackout' ? (full.notes ? '<dt>Notes</dt><dd>' + esc(full.notes) + '</dd>' : '') :
            '<dt>Program</dt><dd>' + esc(full.program || 'Independent') + '</dd><dt>Renter</dt><dd>' + esc(this.rt(full.renterType).label) + (full.activity ? ', ' + esc(full.activity) : '') + (full.skaters ? ', ' + full.skaters + ' skaters' : '') + '</dd>' +
            '<dt>Contact</dt><dd>' + esc(full.contact.name || 'None') + (full.contact.phone ? ', ' + esc(full.contact.phone) : '') + (full.contact.email ? ', ' + esc(full.contact.email) : '') + '</dd>' +
            (full.notes ? '<dt>Notes</dt><dd>' + esc(full.notes) + '</dd>' : '') + '<dt>Price</dt><dd>' + money(p.per) + ' (sample rate)</dd>') +
          (ser.length > 1 ? '<dt>Series</dt><dd>' + ser.length + ' upcoming dates</dd>' : '');
      } else h += '<dt>Details</dt><dd>Only staff and the booking group see the details.</dd>';
      h += '</dl>' + (b.status === 'requested' && this.can('approve') ? '<div class="acts"><button class="primary" data-act="approve" data-s="' + esc(b.seriesId) + '">Approve and assign rooms</button><button data-act="decline" data-s="' + esc(b.seriesId) + '">Decline</button></div>' : '') + '</div>';
      if (b.kind === 'blackout') {
        if (this.can('blackouts')) h += '<div class="dlg-foot"><button type="button" class="danger" data-act="unblock" data-id="' + b.id + '">Remove this block-off</button><button type="button" data-act="close">Close</button></div>';
        else h += '<div class="dlg-foot"><button type="button" data-act="close">Close</button></div>';
        return this.openDialog(h);
      }
      if (this.can('checkin') && today && b.status === 'approved' && !full.checkedIn) h += '<div class="acts" style="margin:.5rem 0"><button data-act="checkin" data-id="' + b.id + '">Check in</button></div>';
      if (this.can('move') && !past) h += '<form data-form="move1" data-id="' + b.id + '"><fieldset><legend>Move this date</legend><div class="row"><label>Date<input type="date" name="date" value="' + b.date + '"></label><label>Start<select name="start">' + this.timeOptions(b.start, c.open, c.close - (b.end - b.start)) + '</select></label>' +
        '<label>Ice<select name="ice">' + ['full', '1a', '1b'].map(v => '<option value="' + v + '"' + (v === b.ice ? ' selected' : '') + '>' + esc(iceName(c, v)) + '</option>').join('') + '</select></label></div><button type="submit">Move this date</button></fieldset></form>';
      if (b.status === 'approved' && (this.can('assignRooms') || (this.can('swapToday') && today))) h += '<form data-form="rooms" data-id="' + b.id + '"><fieldset><legend>Locker rooms on this date</legend>' + this.lockerChecks(full, full.lockers || [], new Set([b.id])) + '<button type="submit">Save rooms</button></fieldset></form>';
      if (this.can('move') && ser.length > 1) h += '<form data-form="shift" data-s="' + esc(b.seriesId) + '"><fieldset><legend>Whole series (' + ser.length + ' upcoming dates)</legend><div class="row"><label>Shift every date by<select name="delta">' +
        [-60, -45, -30, -15, 15, 30, 45, 60].map(d => '<option value="' + d + '"' + (d === 30 ? ' selected' : '') + '>' + (d > 0 ? '+' : '−') + Math.abs(d) + ' min (' + (d > 0 ? 'later' : 'earlier') + ')</option>').join('') + '</select></label></div>' +
        '<div class="acts" style="display:flex;gap:.5rem;flex-wrap:wrap"><button type="submit">Move whole series</button>' + (this.can('cancel') ? '<button type="button" class="danger" data-act="cancelseries" data-s="' + esc(b.seriesId) + '">Cancel whole series</button>' : '') + '</div><div id="sres" role="alert"></div></fieldset></form>';
      if (mine && this.can('requestChange') && !past) {
        const own = this.store.all.filter(x => x.id !== b.id && Engine.live(x) && x.kind !== 'blackout' && x.date >= todayKey() && x.date <= addDays(todayKey(), 21) && this.store.mine(this.actor, x)).sort((p, q) => p.date < q.date ? -1 : p.date > q.date ? 1 : p.start - q.start).slice(0, 30);
        h += '<form data-form="askchange" data-id="' + b.id + '"><fieldset><legend>Ask staff for a change</legend><p class="hint">Nothing changes until staff approve it. You will see the answer under My change requests.</p>' +
          '<div class="row"><label>Change<select name="type"><option value="move">Move to another time</option><option value="release">Give this ice back</option><option value="trade">Trade with another of our times</option></select></label>' +
          '<label>New date<input type="date" name="date" value="' + b.date + '"></label><label>New start<select name="start">' + this.timeOptions(b.start, c.open, c.close - (b.end - b.start)) + '</select></label>' +
          '<label>Ice<select name="ice">' + ['full', '1a', '1b'].map(v => '<option value="' + v + '"' + (v === b.ice ? ' selected' : '') + '>' + esc(iceName(c, v)) + '</option>').join('') + '</select></label></div>' +
          '<label>Trade with<select name="withId"><option value="">Pick one of our times</option>' + own.map(x => '<option value="' + x.id + '">' + esc(x.label) + ', ' + esc(shortDay(x.date)) + ' ' + range(x.start, x.end) + '</option>').join('') + '</select></label>' +
          '<label>Note for staff<input name="note"></label><button class="primary" type="submit">Send to staff</button><div id="cres" role="alert"></div></fieldset></form>';
      }
      h += '<div class="dlg-foot">' + (this.can('cancel') && !past ? '<button type="button" class="danger" data-act="cancel1" data-id="' + b.id + '">Cancel this date</button>' : '') + '<button type="button" data-act="close">Close</button></div>';
      this.openDialog(h);
    }
    tryMove(b, patch) {
      const r = this.store.perform(this.actor, 'move', { id: b.id, patch });
      if (!r.ok) {
        if (r.refused) return { ok: false, html: this.refusedHtml(r) };
        const why = r.reason && /^Not moved/.test(r.reason) ? esc(r.reason) : 'Not moved. ' + esc(r.reason);
        const nb = Object.assign({}, b, patch, { lockersNeeded: 0 });
        const near = r.problems && r.problems.length ? Engine.nearestOpen(nb, this.store.all, this.cfg, new Set([b.id])) : null;
        return { ok: false, html: why + (near != null ? ' Nearest open start for this length: ' + fmt(near) + '.' : '') };
      }
      const nb = r.nb, where = esc(shortDay(nb.date)) + ' ' + range(nb.start, nb.end);
      const moved = r.roomChanged ? ' Locker room changed to ' + nb.lockers.map(i => esc(this.cfg.lockerRooms[i])).join(', ') + ' because the old room was taken.' : '';
      return { ok: true, html: 'Moved ' + esc(b.label) + ' to ' + where + ', ' + esc(iceName(this.cfg, nb.ice)) + '.' + moved };
    }
    shiftSeries(sid, delta, onlyClear) {
      const r = this.store.perform(this.actor, 'shiftSeries', { seriesId: sid, delta, onlyClear });
      const out = this.$dlg.querySelector('#sres');
      if (!r.ok) {
        if (r.fails) { if (out) out.innerHTML = '<div class="status bad"><b>Nothing moved yet.</b> ' + r.fails.length + ' of ' + r.total + ' dates would clash:<ul>' + r.fails.slice(0, 5).map(f => '<li>' + esc(shortDay(f.date)) + ': ' + esc(f.why) + '</li>').join('') + '</ul>' + (r.clear ? '<button type="button" data-act="shiftclear" data-s="' + esc(sid) + '" data-delta="' + delta + '">Move the ' + r.clear + ' clear dates only</button>' : '') + '</div>'; }
        else if (out) out.innerHTML = '<div class="status bad">' + this.refusedHtml(r) + '</div>';
        return;
      }
      this.closeDialog();
      this.toast('ok', 'Moved ' + plural(r.count, 'date') + ' of ' + esc(r.label) + ' ' + (delta > 0 ? delta + ' minutes later' : -delta + ' minutes earlier') + ' in one step.' + (r.skipped ? ' ' + r.skipped + ' clashing date' + (r.skipped > 1 ? 's were' : ' was') + ' left as is.' : ''));
      this.render();
    }
    cancel(ids) {
      const r = this.store.perform(this.actor, 'cancel', { ids });
      this.closeDialog();
      this.toast(r.ok ? 'info' : 'bad', r.ok ? 'Cancelled ' + esc(r.label) + ' (' + plural(r.count, 'date') + '). The time is open again.' : this.refusedHtml(r)); this.render();
    }
    result(r, okHtml) { this.toast(r.ok ? 'ok' : 'bad', r.ok ? okHtml : this.refusedHtml(r)); this.render(); return r; }

    /* ----- Events ----- */
    onClick(e) {
      if (this._suppress) { this._suppress = false; if (e.target.closest('.blk')) { e.preventDefault(); return; } }
      const t = e.target.closest('[data-act]'); if (!t) return;
      const a = t.dataset.act, d = t.dataset;
      const go = () => { this.msg = null; this.render(); };
      const isWeekish = this.view === 'week' || this.view === 'list';
      switch (a) {
        case 'new': return this.openReq({});
        case 'req': return this.openReq({ date: d.d, start: +d.s, ice: d.ice, fromCell: t.classList.contains('cell') });
        case 'prev': this.date = addDays(this.date, isWeekish ? -7 : -1); return go();
        case 'next': this.date = addDays(this.date, isWeekish ? 7 : 1); return go();
        case 'today': this.date = todayKey(); return go();
        case 'view': this.view = d.v; return go();
        case 'tab': this.tab = d.t; return go();
        case 'goday': case 'goto': this.date = d.d; this.view = 'day'; this.tab = 'schedule'; return go();
        case 'reset': { const r = this.store.perform(this.actor, 'reset', {}); this.toast(r.ok ? 'info' : 'bad', r.ok ? 'Demo data reset to the sample week.' : this.refusedHtml(r)); return this.render(); }
        case 'signout': this.sign = null; this.signErr = ''; this.msg = null; this.tab = 'schedule'; return this.render();
        case 'switch': { const id = this.shadowRoot.getElementById('switchto').value; this.sign = { user: id, step: 'code' }; this.signErr = ''; this.msg = null; this.tab = 'schedule'; return this.render(); }
        case 'approve': return this.openApprove(d.s);
        case 'decline': return this.openDecline(d.s);
        case 'open': return this.openDetail(d.id);
        case 'close': return this.closeDialog();
        case 'forget': localStorage.removeItem('rink-schedule-renter'); this.$dlg.querySelectorAll('input[name=name],input[name=phone],input[name=email],input[name=group]').forEach(i => { i.value = ''; }); t.parentNode.removeChild(t); return;
        case 'usestart': { const sel = this.$dlg.querySelector('select[name=start]'); sel.value = d.s; this.updateReq(); sel.focus(); return; }
        case 'chip': { const ta = this.$dlg.querySelector('textarea[name=reason]'); ta.value = d.t; ta.focus(); return; }
        case 'shiftclear': return this.shiftSeries(d.s, +d.delta, true);
        case 'cancel1': return this.cancel([d.id]);
        case 'cancelseries': return this.cancel(this.store.series(d.s).filter(x => Engine.live(x) && x.date >= todayKey()).map(x => x.id));
        case 'checkin': { this.closeDialog(); const b = this.store.byId(d.id); return this.result(this.store.perform(this.actor, 'checkin', { id: d.id }), 'Checked in ' + esc(b ? b.label : '') + '.'); }
        case 'unblock': { this.closeDialog(); return this.result(this.store.perform(this.actor, 'removeBlackout', { id: d.id }), 'Block-off removed. That time can be booked again.'); }
        case 'undo': return this.result(this.store.perform(this.actor, 'undo', { entryId: d.e }), 'Undone. The change was put back and logged.');
        case 'chok': return this.result(this.store.perform(this.actor, 'decideChange', { changeId: d.c, approve: true }), 'Change approved and applied.');
        case 'chno': return this.result(this.store.perform(this.actor, 'decideChange', { changeId: d.c, approve: false, reason: 'Declined by staff.' }), 'Change request declined.');
        case 'ustatus': return this.result(this.store.perform(this.actor, 'setUser', { userId: d.id, patch: { status: d.s } }), 'User updated.');
        case 'clearf': this.f = { res: 'all', prog: 'all', status: 'all', q: '' }; return go();
        case 'bulkmove': { const delta = +this.shadowRoot.getElementById('bulkdelta').value; const r = this.store.perform(this.actor, 'shiftMany', { ids: [...this.sel], delta }); if (r.ok) this.sel.clear(); return this.result(r.fails ? { ok: false, blocked: true, reason: 'Nothing moved. ' + r.fails.length + ' of ' + r.total + ' would clash. ' + r.fails[0].why } : r, 'Moved ' + plural(r.count || 0, 'booking') + ' ' + Math.abs(delta) + ' minutes ' + (delta > 0 ? 'later' : 'earlier') + '.'); }
        case 'bulkcancel': { const r = this.store.perform(this.actor, 'cancel', { ids: [...this.sel] }); if (r.ok) this.sel.clear(); return this.result(r, 'Cancelled ' + plural(r.count || 0, 'booking') + '.'); }
        case 'bulkapprove': { const ids = [...this.sel].filter(id => (this.store.byId(id) || {}).status === 'requested'); const r = this.store.perform(this.actor, 'approve', { ids }); if (r.ok) this.sel.clear(); return this.result(r, 'Approved ' + plural(r.count || 0, 'request') + '. Rooms: ' + esc(r.roomsTxt || '') + '.'); }
      }
    }
    onInput(e) {
      if (e.target.closest('form[data-form=req]')) return this.updateReq();
      const n = e.target.name;
      if (n === 'f-q') { this.f.q = e.target.value; clearTimeout(this._qt); this._qt = setTimeout(() => { this.render(); const q = this.shadowRoot.querySelector('input[name=f-q]'); if (q) { q.focus(); q.setSelectionRange(q.value.length, q.value.length); } }, 250); }
    }
    onChange(e) {
      const t = e.target, n = t.name;
      if (t.closest('form[data-form=req]')) return this.updateReq();
      if (n && n.startsWith('f-') && n !== 'f-q') { this.f[n.slice(2)] = t.value; return this.render(); }
      if (n && n.startsWith('af-')) { this.af[n.slice(3)] = t.value; return this.render(); }
      if (t.dataset.sel) { if (t.checked) this.sel.add(t.dataset.sel); else this.sel.delete(t.dataset.sel); return this.render(); }
      if (t.dataset.cap) {
        this.openUser = t.dataset.user;
        const r = this.store.perform(this.actor, 'toggleCap', { userId: t.dataset.user, cap: t.dataset.cap, on: t.checked });
        return this.result(r, (t.checked ? 'Added' : 'Removed') + ' “' + esc(CAPS[t.dataset.cap]) + '” for ' + esc(this.store.user(t.dataset.user).name) + '. It applies on their next action.');
      }
    }
    onSubmit(e) {
      const f = e.target; e.preventDefault();
      const k = f.dataset.form, el = n => f.elements[n] ? f.elements[n].value : '';
      if (k === 'req') return this.submitReq();
      if (k === 'pw') { this.sign = { user: el('user') || 'u-master', step: 'code' }; this.signErr = ''; return this.render(); }
      if (k === 'code') {
        const s = this.sign;
        if (el('code').trim() === this.cfg.demoStaffCode) { this.sign = { user: s.user, step: 'done' }; this.store.log(s.user, 'signin', 'ok', 'Signed in with two-step code'); this.store.persist(); this.signErr = ''; }
        else { this.signErr = 'That code did not match. Try again.'; this.store.log(s.user, 'signin', 'refused', 'Two-step code did not match', { reason: 'Wrong code' }); this.store.persist(); }
        return this.render();
      }
      if (k === 'pair') {
        if (el('code').trim() === this.cfg.demoStaffCode) { localStorage.setItem(DEVICE_KEY, 'u-ipad'); this.store.log('u-ipad', 'signin', 'ok', 'Lobby iPad paired with two-step code'); this.store.persist(); this.signErr = ''; }
        else this.signErr = 'That code did not match. Try again.';
        return this.render();
      }
      if (k === 'approve') return this.doApprove(f.dataset.s, [...f.querySelectorAll('input[name=room]:checked')].map(x => +x.value));
      if (k === 'decline') return this.doDecline(f.dataset.s, el('reason'));
      if (k === 'move1') {
        const b = this.store.byId(f.dataset.id), start = +el('start');
        const r = this.tryMove(b, { date: el('date'), start, end: start + (b.end - b.start), ice: el('ice') });
        if (r.ok) { this.closeDialog(); this.toast('ok', r.html); this.date = el('date'); this.render(); } else this.openDetail(b.id, { kind: 'bad', html: r.html });
        return;
      }
      if (k === 'rooms') {
        const b = this.store.byId(f.dataset.id), rooms = [...f.querySelectorAll('input[name=room]:checked')].map(x => +x.value);
        const r = this.store.perform(this.actor, 'setRooms', { id: b.id, rooms });
        if (!r.ok) return this.openDetail(b.id, { kind: 'bad', html: this.refusedHtml(r) });
        this.closeDialog(); this.toast('ok', esc(b.label) + ' now has ' + esc(r.txt) + '.'); return this.render();
      }
      if (k === 'swap') {
        const b = this.store.byId(f.dataset.id), from = +el('from'), to = +el('to');
        const rooms = (b.lockers || []).map(i => i === from ? to : i);
        return this.result(this.store.perform(this.actor, 'setRooms', { id: b.id, rooms }), 'Swapped: ' + esc(b.label) + ' now has ' + esc(rooms.map(i => this.cfg.lockerRooms[i]).join(', ')) + '. Logged.');
      }
      if (k === 'shift') return this.shiftSeries(f.dataset.s, +el('delta'), false);
      if (k === 'lockdate') { this.lockDate = el('date') || todayKey(); return this.render(); }
      if (k === 'blackout') {
        const ice = el('ice') || null, rooms = [...f.querySelectorAll('input[name=room]:checked')].map(x => +x.value);
        const r = this.store.perform(this.actor, 'addBlackout', { date: el('date'), start: +el('start'), end: +el('end'), ice, lockers: rooms, label: el('label').trim() || el('reason'), notes: el('reason'), repeatWeeks: +el('weeks') || 1 });
        return this.result(r, 'Blocked off. Nobody can request or book that time now.');
      }
      if (k === 'user') {
        this.openUser = f.dataset.id;
        return this.result(this.store.perform(this.actor, 'setUser', { userId: f.dataset.id, patch: { role: el('role'), program: el('program') || null, team: el('team').trim() || null } }), 'User saved. It applies on their next action.');
      }
      if (k === 'invite') return this.result(this.store.perform(this.actor, 'inviteUser', { name: el('name').trim(), email: el('email').trim(), role: el('role'), program: el('program') || null, team: el('team').trim() || null }), 'Invited (demo). Nothing was sent. Mark them accepted to let them sign in.');
      if (k === 'rates') {
        const renterTypes = this.store.renterTypes().map(t => ({ id: t.id, full: el('full-' + t.id), half: el('half-' + t.id), booking: el('booking-' + t.id) }));
        return this.result(this.store.perform(this.actor, 'setRates', { renterTypes, roomRate: el('roomRate') }), 'Rates and settings saved. The public form uses them now.');
      }
      if (k === 'askchange') {
        const b = this.store.byId(f.dataset.id), type = el('type'), start = +el('start');
        const args = { id: b.id, type, note: el('note').trim() };
        if (type === 'move') args.patch = { date: el('date'), start, end: start + (b.end - b.start), ice: el('ice') };
        if (type === 'trade') args.withId = el('withId');
        const r = this.store.perform(this.actor, 'requestChange', args);
        if (!r.ok) { this.$dlg.querySelector('#cres').innerHTML = '<div class="status bad">' + this.refusedHtml(r) + '</div>'; return; }
        this.closeDialog(); this.toast('ok', 'Sent to staff. Nothing changes until they approve it.'); return this.render();
      }
    }
    onPointerDown(e) {
      const el = e.target.closest('.blk.drag'); if (!el || e.button !== 0) return;
      const b = this.store.byId(el.dataset.id); if (!b) return;
      const x0 = e.clientX, y0 = e.clientY; let moved = false;
      el.setPointerCapture(e.pointerId);
      const mv = ev => { const dx = ev.clientX - x0, dy = ev.clientY - y0; if (!moved && Math.abs(dx) + Math.abs(dy) > 6) { moved = true; el.classList.add('dragging'); } if (moved) el.style.transform = 'translate(' + dx + 'px,' + dy + 'px)'; };
      const up = ev => {
        el.removeEventListener('pointermove', mv); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
        if (!moved) return;
        this._suppress = true; setTimeout(() => { this._suppress = false; }, 300);
        const cell = this.shadowRoot.querySelector('.grid .cell'); const colW = cell.getBoundingClientRect().width;
        const delta = Math.round((ev.clientX - x0) / colW) * this.cfg.step;
        let ice = b.ice;
        if (b.ice !== 'full') {
          const labels = [...this.shadowRoot.querySelectorAll('.grid .rl')].slice(0, 2);
          labels.forEach((l, i) => { const r = l.getBoundingClientRect(); if (ev.clientY >= r.top && ev.clientY < r.bottom) ice = i ? '1b' : '1a'; });
        }
        if (!delta && ice === b.ice) { this.render(); return; }
        const r = this.tryMove(b, { start: b.start + delta, end: b.end + delta, ice });
        this.toast(r.ok ? 'ok' : 'bad', r.html); this.render(); this.announce(r.ok ? 'Moved' : 'Not moved');
      };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    }
  }
  customElements.define('rink-schedule', RinkSchedule);
})();
