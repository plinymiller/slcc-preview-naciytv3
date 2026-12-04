/*!
 * <rink-schedule> drop-in scheduling module. B-Tuff R&D Prototype Lab.
 * INTERNAL PROTOTYPE. Fake data only. No backend: data lives in this browser (localStorage).
 * Embed: <script src="rink-schedule.js" defer></script> then <rink-schedule></rink-schedule>
 * Modes: mode="public" (default), mode="staff", mode="board" (iPad locker board).
 */
(function () {
  'use strict';
  if (customElements.get('rink-schedule')) return;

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
    maxLockersPerBooking: 2,
    gatheringRoom: { name: 'Community room', ratePerHour: 40 },
    renterTypes: [
      { id: 'youth', label: 'Youth or school team', full: 180, half: 100 },
      { id: 'adult', label: 'Adult group or league', full: 220, half: 120 },
      { id: 'private', label: 'Private party or event', full: 250, half: 140 }
    ],
    ratesNote: 'Sample rates for this demo, not Civic Center prices. Locker rooms are included. No payment is taken here.',
    activities: ['Hockey practice', 'Hockey game', 'Figure skating', 'Stick and puck', 'Private skate or party', 'Other'],
    storageKey: 'rink-schedule-demo-v1',
    demoStaffCode: '246810'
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
  const money = n => '$' + Math.round(n).toLocaleString('en-US');
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const overlap = (a, b) => a[0] < b[1] && b[0] < a[1];
  const uid = () => Math.random().toString(36).slice(2, 9);
  const units = ice => ice === 'full' ? ['1a', '1b'] : [ice];
  const iceName = (cfg, ice) => ice === 'full' ? 'Full sheet' : cfg.sheet.halves[ice];
  const iceShort = ice => ice === 'full' ? 'Full' : 'Half ' + ice;

  /* ---------- Conflict engine (shared by renter, staff and board) ---------- */
  const Engine = {
    iceOcc: (b, cfg) => [b.start - cfg.buffers.pre, b.end + cfg.buffers.post],
    lockOcc: (b, cfg) => [b.start - cfg.lockerWindow.before, b.end + cfg.lockerWindow.after],
    roomOcc(b) {
      if (!b.gathering) return null;
      const h = b.gathering.hours * 60;
      return b.gathering.when === 'before' ? [b.start - h, b.start] : b.gathering.when === 'during' ? [b.start, b.end] : [b.end, b.end + h];
    },
    live: b => b.status === 'approved' || b.status === 'requested',
    /** All clashes for a candidate booking. Each clash names the other booking. */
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
    /** Rooms that are free AND not already promised to other pending requests. */
    lockerCapacity(c, list, cfg, ignore) {
      let free = Engine.freeLockers(c, list, cfg, ignore).length;
      for (const b of list) {
        if (b.id === c.id || (ignore && ignore.has(b.id)) || b.status !== 'requested' || b.date !== c.date) continue;
        if (!(b.lockers || []).length && overlap(Engine.lockOcc(c, cfg), Engine.lockOcc(b, cfg))) free -= b.lockersNeeded || 0;
      }
      return Math.max(0, free);
    },
    /** Nearest start time (same length, same ice) with no clash, searching both directions. */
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
    /** Open playable windows on one date for a given ice unit. */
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
    explain(cl, cfg, candidate) {
      const b = cl.with, who = b.status === 'requested' ? 'a pending request' : (b.label || 'another booking');
      if (cl.type === 'ice') return iceName(cfg, b.ice) + ' is taken ' + range(b.start, b.end) + ' by ' + who + ', plus ' + cfg.buffers.post + ' minutes of ' + cfg.buffers.postLabel.toLowerCase() + '.';
      if (cl.type === 'locker') {
        const occ = Engine.lockOcc(b, cfg);
        return cl.rooms.map(r => cfg.lockerRooms[r]).join(' and ') + (cl.rooms.length > 1 ? ' are' : ' is') + ' taken ' + range(occ[0], occ[1]) + ' by ' + who + '.';
      }
      if (cl.type === 'capacity') return 'Not enough free locker rooms at that time.';
      return cfg.gatheringRoom.name + ' is taken at that time by ' + who + '.';
    }
  };

  /* ---------- Seed data: fake teams, fake adult contacts, no kids' names ---------- */
  function seed(cfg) {
    const T = (h, m) => h * 60 + (m || 0);
    const C = [
      ['Dana Sample', '518-555-0101'], ['Chris Example', '518-555-0102'], ['Morgan Placeholder', '518-555-0103'],
      ['Jamie Demo', '518-555-0104'], ['Taylor Fakename', '518-555-0105'], ['Robin Testcase', '518-555-0106'],
      ['Casey Mockup', '518-555-0107'], ['Rec Desk (staff)', '518-555-0100']
    ].map(([name, phone]) => ({ name, phone, email: name.split(' ')[0].toLowerCase() + '@example.com' }));
    // [days (0=Mon), start, end, ice, label, kind, lockersNeeded, renterType, activity, contact]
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
            lockersNeeded: need, lockers: [], renterType: rt, activity: act, skaters: kind === 'public' ? null : 18, gathering: null,
            contact: C[ci], notes: '', source: 'seed' });
        }
      }
    }
    // Pending requests to show the staff queue.
    bookings.push({ id: 'b' + (n++), seriesId: 'r-mensrec', date: addDays(mon, 2), start: T(20), end: T(21), ice: 'full', label: "Men's Rec Skate",
      kind: 'team', status: 'requested', lockersNeeded: 1, lockers: [], renterType: 'adult', activity: 'Hockey practice', skaters: 14, gathering: null,
      contact: C[3], notes: 'First time renting. Flexible by 30 minutes.', source: 'request', ref: 'R-2101' });
    bookings.push({ id: 'b' + (n++), seriesId: 'r-party', date: addDays(mon, 5), start: T(11, 15), end: T(12, 15), ice: '1b', label: 'Birthday skate',
      kind: 'private', status: 'requested', lockersNeeded: 0, lockers: [], renterType: 'private', activity: 'Private skate or party', skaters: 20,
      gathering: { when: 'after', hours: 1 }, contact: C[4], notes: '', source: 'request', ref: 'R-2102' });
    // Assign locker rooms to approved bookings with the same allocator staff use.
    bookings.sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start);
    for (const b of bookings) {
      if (b.status !== 'approved' || !b.lockersNeeded) continue;
      b.lockers = Engine.freeLockers(b, bookings, cfg).slice(0, b.lockersNeeded);
    }
    return { version: 3, bookings, outbox: [], nextRef: 2103 };
  }

  /* ---------- Store: every write goes through the conflict engine ---------- */
  const stores = {};
  class Store {
    constructor(cfg) {
      this.cfg = cfg; this.key = cfg.storageKey; this.subs = new Set(); this.load();
      window.addEventListener('storage', e => { if (e.key === this.key) { this.load(); this.emit(); } });
    }
    static for(cfg) { return stores[cfg.storageKey] || (stores[cfg.storageKey] = new Store(cfg)); }
    load() {
      let d = null; try { d = JSON.parse(localStorage.getItem(this.key)); } catch (e) { d = null; }
      if (!d || d.version !== 3 || d.seedWeek !== mondayOf(todayKey())) { d = seed(this.cfg); d.seedWeek = mondayOf(todayKey()); this.data = d; this.persist(); }
      else this.data = d;
    }
    persist() { try { localStorage.setItem(this.key, JSON.stringify(this.data)); } catch (e) { /* storage full or blocked: keep in memory */ } }
    commit() { this.persist(); this.emit(); }
    emit() { this.subs.forEach(f => f()); }
    reset() { this.data = seed(this.cfg); this.data.seedWeek = mondayOf(todayKey()); this.commit(); }
    get all() { return this.data.bookings; }
    byId(id) { return this.all.find(b => b.id === id); }
    series(sid) { return this.all.filter(b => b.seriesId === sid); }
    /** Validate a batch against existing data and each other. Returns clash list per item. */
    check(items, ignore) {
      const list = this.all.slice(); const problems = [];
      for (const c of items) {
        const cl = Engine.conflicts(c, list, this.cfg, ignore);
        if (c.status === 'requested' && !(c.lockers || []).length && Engine.lockerCapacity(c, list, this.cfg, ignore) < (c.lockersNeeded || 0)) {
          cl.push({ type: 'capacity', with: c });
        }
        if (cl.length) problems.push({ item: c, clashes: cl }); else list.push(c);
      }
      return problems;
    }
    add(items) {
      const problems = this.check(items);
      if (problems.length) return { ok: false, problems };
      items.forEach(c => this.all.push(c)); this.commit(); return { ok: true };
    }
    /** Replace bookings with edited copies, all-or-nothing. Used by move, bulk move, room changes. */
    replace(edited) {
      const ignore = new Set(edited.map(b => b.id));
      const problems = this.check(edited, ignore);
      if (problems.length) return { ok: false, problems };
      edited.forEach(e => { const i = this.all.findIndex(b => b.id === e.id); this.all[i] = e; });
      this.commit(); return { ok: true };
    }
    note(entry) { this.data.outbox.unshift(Object.assign({ at: new Date().toISOString() }, entry)); }
  }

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
.openbtn{width:100%;min-height:40px;font-size:.82rem;background:var(--_open);border:1px dashed var(--_open-line);color:var(--rs-open-ink,#163f2a);justify-content:flex-start;text-align:left;padding:.3rem .45rem;flex-direction:column;align-items:flex-start;gap:0}
.openbtn b{font-weight:700}
/* Day grid */
.rs-scroll{overflow-x:auto;border:1px solid var(--_line);border-radius:var(--_radius);background:var(--_bg)}
.grid{display:grid;grid-template-columns:var(--_label) repeat(var(--n),minmax(var(--_col),1fr));grid-auto-rows:minmax(54px,auto);position:relative;min-width:calc(var(--_label) + var(--n) * var(--_col))}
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
`;

  /* ---------- The element ---------- */
  class RinkSchedule extends HTMLElement {
    static get observedAttributes() { return ['mode', 'view', 'date']; }
    constructor() {
      super();
      this.attachShadow({ mode: 'open' });
      this.cfg = Object.assign({}, DEFAULT_CONFIG);
      this.msg = null; // {kind, html}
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
      this.shadowRoot.addEventListener('change', e => this.onInput(e));
      this.shadowRoot.addEventListener('submit', e => this.onSubmit(e));
      this.shadowRoot.addEventListener('pointerdown', e => this.onPointerDown(e));
      if (this.mode === 'board') this._tick = setInterval(() => this.render(), 30000);
      this.render();
    }
    disconnectedCallback() { this.store && this.store.subs.delete(this._sub); clearInterval(this._tick); }
    attributeChangedCallback(n, o, v) { if (!this.store || o === v) return; if (n === 'mode') this.mode = v; if (n === 'view') this.view = v; if (n === 'date') this.date = v; this.render(); }
    get staff() { return this.mode === 'staff'; }
    announce(t) { this.$live.textContent = ''; setTimeout(() => { this.$live.textContent = t; }, 30); }
    H(level, cls, html) { const l = Math.min(6, this.hl + level); return '<h' + l + (cls ? ' class="' + cls + '"' : '') + '>' + html + '</h' + l + '>'; }
    label(b) {
      if (this.staff) return b.label + (b.status === 'requested' ? ' (request)' : '');
      if (b.status === 'requested') return 'Requested';
      if (b.kind === 'private') return 'Private rental';
      return b.label;
    }
    cls(b) { return b.status === 'requested' ? 'held' : b.kind === 'public' ? 'public' : ''; }
    rt(id) { return this.cfg.renterTypes.find(r => r.id === id) || this.cfg.renterTypes[0]; }
    dirUrl() {
      const a = encodeURIComponent(this.cfg.address);
      const apple = /iPhone|iPad|Macintosh/.test(navigator.userAgent) && 'ontouchend' in document;
      return apple ? 'https://maps.apple.com/?daddr=' + a : 'https://www.google.com/maps/dir/?api=1&destination=' + a;
    }

    /* ----- Render ----- */
    render() {
      if (!this.$main) return;
      const keepScroll = this.shadowRoot.querySelector('.rs-scroll');
      const sx = keepScroll ? keepScroll.scrollLeft : null;
      if (this.mode === 'board') { this.$main.innerHTML = this.renderBoard(); return; }
      if (this.staff && sessionStorage.getItem('rs-staff') !== 'yes') { this.$main.innerHTML = this.renderSignIn(); return; }
      const c = this.cfg;
      const isWeek = this.view === 'week';
      const mon = mondayOf(this.date);
      const rangeLabel = isWeek ? dayName(mon, { month: 'short', day: 'numeric' }) + ' – ' + dayName(addDays(mon, 6), { month: 'short', day: 'numeric', year: 'numeric' }) : dayName(this.date, { weekday: 'long', month: 'long', day: 'numeric' });
      let h = '<div class="rs" part="root">';
      h += '<div class="rs-head"><div>' + this.H(0, 'rs-title', this.staff ? 'Staff schedule: ice and rooms' : 'Ice schedule') +
        '<p class="rs-sub">' + esc(c.facility) + '. Times are ' + esc(c.zoneLabel) + '.</p></div><div class="rs-actions">';
      if (this.staff) h += '<button class="primary" data-act="new">Add booking</button><button data-act="reset">Reset demo data</button><button class="quiet" data-act="signout">Sign out</button>';
      else h += '<button class="primary" data-act="new">Request ice time</button><a class="btn" href="' + esc(this.dirUrl()) + '" target="_blank" rel="noopener">Directions to the rink</a>';
      h += '</div></div>';
      if (!this.staff) h += '<div class="rs-how"><ol><li>Tap a green open time.</li><li>Pick full or half ice, and repeats if you need them.</li><li>See the price, then send. Staff confirm before it is booked.</li></ol></div>';
      if (this.msg) h += '<div class="status ' + this.msg.kind + ' toast" role="alert">' + this.msg.html + '</div>';
      if (this.staff) h += this.renderQueue();
      h += '<div class="rs-bar"><div class="rs-nav"><button data-act="prev" aria-label="Previous ' + (isWeek ? 'week' : 'day') + '">‹ Prev</button><button data-act="today">Today</button><button data-act="next" aria-label="Next ' + (isWeek ? 'week' : 'day') + '">Next ›</button><span class="rs-range" aria-live="polite">' + esc(rangeLabel) + '</span></div>' +
        '<div class="rs-tabs" role="group" aria-label="View"><button data-act="view" data-v="week" aria-pressed="' + isWeek + '">Week</button><button data-act="view" data-v="day" aria-pressed="' + !isWeek + '">Day</button></div></div>';
      h += '<ul class="rs-legend" aria-label="Key"><li><span class="sw k-open"></span>Open</li><li><span class="sw k-booked"></span>Booked</li><li><span class="sw k-public"></span>Public skate and drop-in</li><li><span class="sw k-held"></span>Requested, waiting for staff</li>' + (isWeek ? '' : '<li><span class="sw k-resurface"></span>' + esc(c.buffers.postLabel) + '</li>') + '</ul>';
      h += isWeek ? this.renderWeek(mon) : this.renderDay(this.date);
      if (this.staff) h += this.renderOutbox();
      h += '</div>';
      this.$main.innerHTML = h;
      const sc = this.shadowRoot.querySelector('.rs-scroll');
      if (sc) {
        if (sx != null) sc.scrollLeft = sx;
        else if (this.date === todayKey()) { const nl = sc.querySelector('.nowline'); if (nl) sc.scrollLeft = Math.max(0, nl.offsetLeft - 200); }
      }
    }
    dayItems(date) {
      const seen = new Set();
      return this.store.all.filter(b => b.date === date && Engine.live(b)).sort((a, b) => a.start - b.start || a.ice.localeCompare(b.ice))
        .filter(b => { const k = b.id; if (seen.has(k)) return false; seen.add(k); return true; });
    }
    futureOpen(date, ice, minLen) {
      const t = todayKey(); if (date < t) return [];
      let w = Engine.openWindows(date, ice, this.store.all, this.cfg, minLen);
      if (date === t) { const n = Math.ceil(nowMin() / this.cfg.step) * this.cfg.step; w = w.map(([s, e]) => [Math.max(s, n), e]).filter(([s, e]) => e - s >= minLen); }
      return w;
    }
    renderWeek(mon) {
      let h = '<div class="rs-week">';
      for (let i = 0; i < 7; i++) {
        const d = addDays(mon, i);
        const items = this.dayItems(d);
        const opens = this.futureOpen(d, 'full', 45).map(w => ({ open: true, start: w[0], end: w[1] }));
        const all = items.map(b => ({ b, start: b.start })).concat(opens).sort((a, b) => a.start - b.start);
        h += '<section class="rs-day' + (d === todayKey() ? ' today' : '') + '" aria-label="' + esc(dayName(d)) + '">' + this.H(1, 'dayhd', '<button data-act="goday" data-d="' + d + '" aria-label="Open day view for ' + esc(dayName(d)) + '">' + esc(dayName(d, { weekday: 'short', month: 'short', day: 'numeric' })) + '</button>') + '<ul class="rs-items">';
        for (const x of all) {
          if (x.open) { h += '<li><button class="openbtn" data-act="req" data-d="' + d + '" data-s="' + x.start + '" data-ice="full" aria-label="Request open ice ' + esc(dayName(d)) + ' from ' + fmt(x.start) + '"><b>Open ice</b><span class="t">' + fmtShort(x.start) + '–' + fmtShort(x.end) + '</span></button></li>'; continue; }
          const b = x.b;
          h += '<li class="it ' + this.cls(b) + '"><span class="t">' + fmtShort(b.start) + '–' + fmtShort(b.end) + (b.ice !== 'full' ? ' · ' + iceShort(b.ice) : '') + '</span><b>' + esc(this.label(b)) + '</b>' +
            ((b.lockers || []).length && b.status === 'approved' && b.kind !== 'private' ? '<span>' + b.lockers.map(r => 'Room ' + (r + 1)).join(', ') + '</span>' : '') + '</li>';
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
      let h = '<div class="rs-scroll" tabindex="0" role="region" aria-label="' + (this.staff ? 'Resource grid' : 'Day grid') + ' for ' + esc(dayName(date)) + '. Scroll sideways for more times."><div class="grid" style="--n:' + n + '" data-grid>';
      h += '<div class="corner"></div>';
      for (let m = c.open; m < c.close; m += 60) h += '<div class="hr" style="grid-column:' + col(m) + ' / span 4">' + fmtShort(m) + '</div>';
      rows.forEach((r, ri) => {
        const gr = ri + 2;
        h += '<div class="rl' + (r.group ? ' group' : '') + '" style="grid-row:' + gr + '">' + esc(r.name) + (r.sub ? '<small>' + esc(r.sub) + '</small>' : '') + '</div>';
        for (let m = c.open; m < c.close; m += c.step) {
          const hcls = (m % 60 === 0 ? ' h' : '');
          if (!this.staff && !r.locker && !r.room) {
            const occ = this.store.all.filter(b => Engine.live(b) && b.date === date && units(b.ice).includes(r.id)).map(b => Engine.iceOcc(b, c));
            const isPast = past || (isToday && m < nm) || occ.some(o => overlap(o, [m, m + c.step]));
            h += '<button class="cell' + hcls + (isPast ? ' past' : '') + '" tabindex="-1" style="grid-row:' + gr + ';grid-column:' + col(m) + '" ' + (isPast ? 'disabled aria-hidden="true"' : 'data-act="req" data-d="' + date + '" data-s="' + m + '" data-ice="' + r.id + '" aria-label="Request ' + esc(r.name) + ' at ' + fmt(m) + '"') + '></button>';
          } else h += '<div class="cell' + hcls + '" style="grid-row:' + gr + ';grid-column:' + col(m) + '"></div>';
        }
      });
      for (const b of this.dayItems(date)) {
        const rr = b.ice === 'full' ? rowOf('1a') + ' / span 2' : String(rowOf(b.ice));
        const lbl = esc(this.label(b)), t = range(b.start, b.end);
        const aria = lbl + ', ' + iceName(c, b.ice) + ', ' + t + ((b.lockers || []).length ? ', ' + b.lockers.map(i => c.lockerRooms[i]).join(', ') : '');
        const tag = this.staff ? 'button' : 'div';
        h += '<' + tag + ' class="blk ' + this.cls(b) + (this.staff && !past ? ' drag' : '') + '" style="grid-row:' + rr + ';grid-column:' + col(b.start) + ' / ' + col(b.end) + '" ' +
          (this.staff ? 'data-act="open" data-id="' + b.id + '" aria-label="' + aria + '. Open details."' : 'role="note" aria-label="' + aria + '"') + ' title="' + aria + '"><b>' + lbl + '</b><span>' + fmtShort(b.start) + '–' + fmtShort(b.end) + '</span></' + tag + '>';
        if (c.buffers.post) h += '<div class="blk rs-resurf" aria-hidden="true" title="' + esc(c.buffers.postLabel) + '" style="grid-row:' + rr + ';grid-column:' + col(b.end) + ' / ' + col(b.end + c.buffers.post) + '"></div>';
        if (this.staff) {
          const lo = Engine.lockOcc(b, c);
          (b.lockers || []).forEach(i => { h += '<button class="blk lock ' + this.cls(b) + '" data-act="open" data-id="' + b.id + '" style="grid-row:' + rowOf('L' + i) + ';grid-column:' + col(lo[0]) + ' / ' + col(lo[1]) + '" aria-label="' + esc(c.lockerRooms[i]) + ': ' + lbl + ', ' + range(lo[0], lo[1]) + '"><b>' + lbl + '</b><span>' + fmtShort(lo[0]) + '–' + fmtShort(lo[1]) + '</span></button>'; });
          const ro = Engine.roomOcc(b);
          if (ro) h += '<button class="blk lock ' + this.cls(b) + '" data-act="open" data-id="' + b.id + '" style="grid-row:' + rowOf('G') + ';grid-column:' + col(ro[0]) + ' / ' + col(ro[1]) + '" aria-label="' + esc(c.gatheringRoom.name) + ': ' + lbl + '"><b>' + lbl + '</b><span>' + fmtShort(ro[0]) + '–' + fmtShort(ro[1]) + '</span></button>';
        }
      }
      if (isToday && nm >= c.open && nm < c.close) h += '<div class="nowline" style="left:calc(var(--_label) + (100% - var(--_label)) * ' + ((nm - c.open) / (c.close - c.open)).toFixed(4) + ')"></div>';
      h += '</div></div>';
      if (!this.staff) {
        const full = this.futureOpen(date, 'full', 45);
        const halves = ['1a', '1b'].flatMap(u => this.futureOpen(date, u, 45).filter(w => !full.some(f => f[0] <= w[0] && f[1] >= w[1])).map(w => ({ u, w })));
        h += '<div class="rs-openlist">' + this.H(1, '', 'Open ice on ' + esc(dayName(date, { weekday: 'long', month: 'short', day: 'numeric' }))) + '<ul>';
        full.forEach(w => { h += '<li><button class="openbtn" data-act="req" data-d="' + date + '" data-s="' + w[0] + '" data-ice="full"><b>Full sheet</b>' + range(w[0], w[1]) + '</button></li>'; });
        halves.forEach(({ u, w }) => { h += '<li><button class="openbtn" data-act="req" data-d="' + date + '" data-s="' + w[0] + '" data-ice="' + u + '"><b>Half ' + u + ' only</b>' + range(w[0], w[1]) + '</button></li>'; });
        if (!full.length && !halves.length) h += '<li class="muted">No open ice left on this day. Try the next day.</li>';
        h += '</ul><p class="note">Every ice time is followed by ' + c.buffers.post + ' minutes of ' + esc(c.buffers.postLabel.toLowerCase()) + '. Open times already allow for it.</p></div>';
      } else h += '<p class="note">Drag an ice booking sideways to move it, or between Half 1a and Half 1b. Moves that would clash are blocked. Click any booking for details, room changes and series edits.</p>';
      return h;
    }

    /* ----- Staff pieces ----- */
    renderSignIn() {
      const step = sessionStorage.getItem('rs-staff') === 'code';
      return '<div class="rs" part="root"><div class="signin">' + this.H(0, 'rs-title', 'Staff sign-in') +
        '<p class="rs-sub">Two-step sign-in protects the staff side. Demo only: any password works, and the code is ' + esc(this.cfg.demoStaffCode) + '.</p>' +
        (step
          ? '<form data-form="code"><label>6-digit code from your authenticator app<input name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label>' + (this.signErr ? '<p class="err" role="alert">' + esc(this.signErr) + '</p>' : '') + '<div class="dlg-foot"><button class="primary" type="submit">Verify and sign in</button></div></form>'
          : '<form data-form="pw"><label>Staff email<input name="email" type="email" autocomplete="username" required value="desk@example.com"></label><label>Password<input name="pw" type="password" autocomplete="current-password" required></label><div class="dlg-foot"><button class="primary" type="submit">Continue</button></div></form>') +
        '</div></div>';
    }
    groupsOf(status) {
      const m = new Map();
      this.store.all.filter(b => b.status === status).sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : a.start - b.start)
        .forEach(b => { if (!m.has(b.seriesId)) m.set(b.seriesId, []); m.get(b.seriesId).push(b); });
      return [...m.values()];
    }
    priceOf(b, count) {
      const r = this.rt(b.renterType), rate = b.ice === 'full' ? r.full : r.half, hrs = (b.end - b.start) / 60;
      const room = b.gathering ? b.gathering.hours * this.cfg.gatheringRoom.ratePerHour : 0;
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
          '<dt>When</dt><dd>' + (g.length > 1 ? g.length + ' dates: ' + g.slice(0, 3).map(x => esc(dayName(x.date, { weekday: 'short', month: 'short', day: 'numeric' }))).join(', ') + (g.length > 3 ? ' and ' + (g.length - 3) + ' more' : '') : esc(dayName(b.date))) + ', ' + range(b.start, b.end) + '</dd>' +
          '<dt>Ice</dt><dd>' + esc(iceName(this.cfg, b.ice)) + '</dd>' +
          '<dt>Group</dt><dd>' + esc(this.rt(b.renterType).label) + ', ' + esc(b.activity) + ', ' + esc(b.skaters) + ' skaters</dd>' +
          '<dt>Rooms</dt><dd>' + (b.lockersNeeded ? b.lockersNeeded + ' locker room' + (b.lockersNeeded > 1 ? 's' : '') + ' (assign on approve)' : 'No locker rooms') + (b.gathering ? '. ' + esc(this.cfg.gatheringRoom.name) + ' ' + b.gathering.hours + ' hr ' + b.gathering.when : '') + '</dd>' +
          '<dt>Contact</dt><dd>' + esc(b.contact.name) + ', ' + esc(b.contact.phone) + ', ' + esc(b.contact.email) + '</dd>' +
          (b.notes ? '<dt>Notes</dt><dd>' + esc(b.notes) + '</dd>' : '') +
          '<dt>Price shown</dt><dd>' + money(p.total) + (g.length > 1 ? ' (' + money(p.per) + ' x ' + g.length + ')' : '') + '</dd></dl>' +
          '<div class="acts"><button class="primary" data-act="approve" data-s="' + esc(b.seriesId) + '">Approve and assign rooms</button><button data-act="decline" data-s="' + esc(b.seriesId) + '">Decline</button><button class="quiet" data-act="goto" data-d="' + b.date + '">Show on grid</button></div></article>';
      }
      return h + '</div>';
    }
    renderOutbox() {
      const o = this.store.data.outbox.slice(0, 6);
      return this.H(1, 'sec', 'Notices to renters') + '<p class="note">Demo: these are drafts. Nothing is sent from this prototype.</p>' +
        (o.length ? '<ul class="outbox">' + o.map(x => '<li><b>' + esc(x.subject) + '</b><br>To ' + esc(x.to) + '. ' + esc(x.text) + '</li>').join('') + '</ul>' : '<p class="muted">None yet.</p>');
    }

    /* ----- iPad locker board ----- */
    renderBoard() {
      const c = this.cfg, d = todayKey(), nm = nowMin();
      const items = this.dayItems(d).filter(b => b.status === 'approved');
      const onIce = items.filter(b => b.start <= nm && nm < b.end);
      const nextIce = items.find(b => b.start > nm);
      const label = b => b.kind === 'private' ? 'Private rental' : b.label;
      let h = '<div class="board" part="root"><div class="board-top">' + this.H(0, '', 'Locker rooms') + '<div><span class="clock">' + fmt(nm) + '</span> <span>' + esc(dayName(d)) + '</span></div></div>';
      h += '<p class="onice">' + (onIce.length ? 'On the ice now: ' + onIce.map(b => '<b>' + esc(label(b)) + '</b> (' + esc(iceShort(b.ice)) + ', until ' + fmt(b.end) + ')').join(' and ') : 'Ice is clear right now.') + (onIce.length ? '.' : '') + (nextIce ? ' Next on: <b>' + esc(label(nextIce)) + '</b> at ' + fmt(nextIce.start) + '.' : '') + '</p><div class="tiles">';
      c.lockerRooms.forEach((name, i) => {
        const mine = items.filter(b => (b.lockers || []).includes(i));
        const now = mine.find(b => { const o = Engine.lockOcc(b, c); return o[0] <= nm && nm < o[1]; });
        const next = mine.find(b => Engine.lockOcc(b, c)[0] > nm);
        h += '<section class="tile' + (now ? ' busy' : '') + '" aria-label="' + esc(name) + '">' + this.H(1, '', esc(name)) + '<div class="num" aria-hidden="true">' + (i + 1) + '</div>' +
          (now ? '<div class="who">' + esc(label(now)) + '</div><div class="when">On ice ' + range(now.start, now.end) + ' · ' + esc(iceShort(now.ice)) + '. Room until ' + fmt(Engine.lockOcc(now, c)[1]) + '.</div>' : '<div class="who">Free now</div>') +
          '<div class="next">' + (next ? 'Next: ' + esc(label(next)) + ', room from ' + fmt(Engine.lockOcc(next, c)[0]) : 'Nothing else today') + '</div></section>';
      });
      return h + '</div><p class="board-foot">Team names only. Updates on its own every 30 seconds.</p></div>';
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
        return '<label><input type="checkbox" name="room" value="' + i + '"' + (picked.includes(i) && !u ? ' checked' : '') + (u ? ' disabled aria-describedby="room-note-' + i + '"' : '') + '>' + esc(n) +
          (u ? ' <span class="hint" id="room-note-' + i + '">Taken ' + range(...Engine.lockOcc(u, this.cfg)) + ' by ' + esc(u.label) + (free.length ? '. Try ' + esc(this.cfg.lockerRooms[free[0]]) + '.' : '') + '</span>' : '') + '</label>';
      }).join('') + '</div>';
    }
    allocate(b, preferred, need, list, ignore) {
      const free = Engine.freeLockers(b, list, this.cfg, ignore);
      const pick = preferred.filter(r => free.includes(r)).slice(0, need);
      for (const r of free) { if (pick.length >= need) break; if (!pick.includes(r)) pick.push(r); }
      return pick.length >= need ? pick.sort() : null;
    }

    /* ----- Request form (renter) and Add booking (staff) ----- */
    openReq(o) {
      const c = this.cfg, st = this.staff;
      let date = o.date || this.date; if (date < todayKey()) date = todayKey();
      let start = o.start, ice = o.ice || 'full';
      if (start == null) {
        for (let i = 0; i < 14 && start == null; i++) { const w = this.futureOpen(addDays(date, i), 'full', c.defaultLength); if (w.length) { date = addDays(date, i); start = w[0][0]; } }
        if (start == null) start = c.open;
      }
      start = Math.min(start, c.close - c.defaultLength);
      if (ice !== 'full') { /* tapping a half cell: offer full sheet if both halves are free */
        const t = { id: '_', date, start: +start, end: +start + c.defaultLength, ice: 'full' };
        if (!Engine.conflicts(t, this.store.all, c).length && o.fromCell) ice = 'full';
      }
      const saved = st ? {} : (JSON.parse(localStorage.getItem('rink-schedule-renter') || 'null') || {});
      const rtOpts = c.renterTypes.map(r => '<option value="' + r.id + '"' + (saved.renterType === r.id ? ' selected' : '') + '>' + esc(r.label) + '</option>').join('');
      const actOpts = c.activities.map(a => '<option' + (saved.activity === a ? ' selected' : '') + '>' + esc(a) + '</option>').join('');
      const lenOpts = c.lengths.map(l => '<option value="' + l + '"' + (l === c.defaultLength ? ' selected' : '') + '>' + (l % 60 ? (l / 60).toFixed(2).replace(/0$/, '') : l / 60) + ' hr (' + l + ' min)</option>').join('');
      const iceR = ['full', '1a', '1b'].map(v => '<label><input type="radio" name="ice" value="' + v + '"' + (v === ice ? ' checked' : '') + '>' + esc(iceName(c, v)) + '</label>').join('');
      let h = this.head(st ? 'Add a booking' : 'Request ice time') + '<form data-form="req" novalidate>';
      if (!st) h += '<p class="note" style="margin:0">About 2 minutes. Nothing is booked or charged until staff approve.' + (saved.name ? ' Your details are filled in from your last request on this device. <button type="button" class="quiet" data-act="forget">Clear them</button>' : '') + '</p>';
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
        '<label>' + (st ? 'Name on schedule' : 'Team or group name') + '<span class="hint">Shown on the public schedule. Private events show as “Private rental”.</span><input name="group" autocomplete="organization" value="' + esc(saved.group || '') + '" required></label></div><div class="row">' +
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
        lockers: this.staff ? null : +(radio('lockers') || 0), rooms: [...f.querySelectorAll('input[name=room]:checked')].map(x => +x.value),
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
      const kind = s.renterType === 'private' ? 'private' : 'team';
      return this.reqDates(s).map(d => ({
        id: 'b' + uid(), seriesId: sid || 'tmp', date: d, start: s.start, end: s.end, ice: s.ice, label: s.group || (kind === 'private' ? 'Private rental' : 'New booking'),
        kind, status: this.staff ? 'approved' : 'requested', lockersNeeded: this.staff ? s.rooms.length : s.lockers, lockers: this.staff ? s.rooms.slice() : [],
        renterType: s.renterType, activity: s.activity, skaters: s.skaters ? +s.skaters : null, gathering: s.gwhen !== 'none' ? { when: s.gwhen, hours: s.ghours } : null,
        contact: { name: s.name, phone: s.phone, email: s.email }, notes: s.notes, source: this.staff ? 'staff' : 'request'
      }));
    }
    /** Check each date on its own and say why it fails, in plain words. */
    judge(c) {
      const cfg = this.cfg, list = this.store.all;
      const cl = Engine.conflicts(c, list, cfg);
      const reasons = cl.map(x => Engine.explain(x, cfg, c));
      if (!this.staff && c.lockersNeeded) {
        const cap = Engine.lockerCapacity(c, list, cfg);
        if (cap < c.lockersNeeded) { const o = Engine.lockOcc(c, cfg); reasons.push('Only ' + cap + ' locker room' + (cap === 1 ? ' is' : 's are') + ' free ' + range(o[0], o[1]) + '. Ask for ' + (cap ? cap : 'no') + ' room' + (cap === 1 ? '' : 's') + ', or pick another time.'); }
      }
      if (this.staff && cl.some(x => x.type === 'locker')) {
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
      if (this.staff) {
        const rp = $('roompick'); const first = cands[0] || { date: s.date, start: s.start, end: s.end, lockers: [] };
        rp.innerHTML = this.lockerChecks(Object.assign({ id: '_' }, first), s.rooms);
        const want = [...rp.querySelectorAll('input[name=room]:checked')].map(x => +x.value);
        cands.forEach(c => { c.lockers = this.allocate(c, want, want.length, this.store.all) || want.slice(); c.lockersNeeded = want.length; });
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
        '<ul class="dates">' + judged.map(j => '<li' + (j.why.length ? ' class="x" title="' + esc(j.why.join(' ')) + '"' : '') + '>' + esc(dayName(j.c.date, { weekday: 'short', month: 'short', day: 'numeric' })) + (j.why.length ? ' (clash)' : '') + '</li>').join('') + '</ul>' +
        (judged.filter(j => j.why.length).slice(0, 3).map(j => '<p class="note" style="margin:.3rem 0 0">' + esc(dayName(j.c.date, { month: 'short', day: 'numeric' })) + ': ' + esc(j.why[0]) + '</p>').join('')) + '</div>';
      if (!this.staff && first) {
        const cap = Engine.lockerCapacity(first, this.store.all, cfg);
        $('lockinfo').textContent = cap + ' of ' + cfg.lockerRooms.length + ' locker rooms are free at that time. Staff assign the rooms to this booking when they approve it.';
      }
      // Price: every fee, before sending.
      const r = this.rt(s.renterType), rate = s.ice === 'full' ? r.full : r.half, hrs = s.len / 60;
      const room = s.gwhen !== 'none' ? s.ghours * cfg.gatheringRoom.ratePerHour : 0;
      const nLock = this.staff ? s.rooms.length : s.lockers;
      const per = rate * hrs + room, n = Math.max(okN, 0);
      $('price').innerHTML = '<h3>Price before you send</h3><table><tbody>' +
        '<tr><td>Ice: ' + esc(iceName(cfg, s.ice)) + ', ' + hrs + ' hr at ' + money(rate) + '/hr (' + esc(r.label.toLowerCase()) + ')</td><td>' + money(rate * hrs) + '</td></tr>' +
        (room ? '<tr><td>' + esc(cfg.gatheringRoom.name) + ', ' + s.ghours + ' hr at ' + money(cfg.gatheringRoom.ratePerHour) + '/hr</td><td>' + money(room) + '</td></tr>' : '') +
        '<tr><td>Locker rooms (' + nLock + ')</td><td>Included</td></tr>' +
        '<tr><td>' + esc(cfg.buffers.postLabel) + ' after your time</td><td>Included</td></tr>' +
        (n > 1 ? '<tr><td>Per date</td><td>' + money(per) + '</td></tr><tr><td>Dates</td><td>x ' + n + '</td></tr>' : '') +
        '<tr class="total"><td>Total' + (n > 1 ? ' for ' + n + ' dates' : '') + '</td><td data-total>' + money(per * n) + '</td></tr></tbody></table>' +
        '<p class="note" style="margin:.4rem 0 0">No other fees. ' + esc(cfg.ratesNote) + '</p>';
    }
    submitReq() {
      const s = this.readReq(), errs = [];
      if (!s.group) errs.push(this.staff ? 'Add a name for the schedule.' : 'Add your team or group name.');
      if (!this.staff) {
        if (!s.skaters || +s.skaters < 1) errs.push('Add how many skaters.');
        if (!s.name) errs.push('Add your name.');
        if (!s.phone && !s.email) errs.push('Add a phone number or email so staff can reach you.');
      }
      const ok = (this._judged || []).filter(j => !j.why.length).map(j => j.c);
      if (!ok.length) errs.push('None of the dates are open. Pick the nearest open time shown above.');
      const fe = this.$dlg.querySelector('#formerr');
      if (errs.length) { fe.innerHTML = '<div class="status bad"><b>Before you send:</b><ul>' + errs.map(e => '<li>' + esc(e) + '</li>').join('') + '</ul></div>'; fe.scrollIntoView({ block: 'nearest' }); return; }
      const sid = (this.staff ? 's-' : 'r-') + uid();
      const ref = 'R-' + (this.store.data.nextRef++);
      ok.forEach(c => { c.seriesId = sid; if (!this.staff) c.ref = ref; });
      if (this.staff) {
        // Staff bookings get rooms now. Same rooms on each date when free, otherwise another free room.
        const list = this.store.all.slice();
        for (const c of ok) { const pick = this.allocate(c, s.rooms, s.rooms.length, list); if (!pick) { fe.innerHTML = '<div class="status bad">Not enough free locker rooms on ' + esc(dayName(c.date)) + '.</div>'; return; } c.lockers = pick; list.push(c); }
      }
      const res = this.store.add(ok);
      if (!res.ok) { fe.innerHTML = '<div class="status bad">' + res.problems.map(p => esc(this.judge(p.item).join(' ') || 'That time is no longer open.')).join('<br>') + '</div>'; return; }
      if (!this.staff) {
        localStorage.setItem('rink-schedule-renter', JSON.stringify({ group: s.group, renterType: s.renterType, activity: s.activity, skaters: s.skaters, name: s.name, phone: s.phone, email: s.email, lockers: s.lockers }));
        this.store.note({ to: s.email || s.phone, subject: 'Request received ' + ref, text: 'We got your request for ' + ok.length + ' date' + (ok.length > 1 ? 's' : '') + ' starting ' + dayName(ok[0].date) + ', ' + range(s.start, s.end) + '. It is held as Requested until staff review it.' });
        this.store.commit();
        const p = ok[0], tot = this.$dlg.querySelector('[data-total]').textContent;
        this.openDialog(this.head('Request sent') + '<p>Your reference</p><p class="done-ref" data-ref>' + ref + '</p>' +
          '<div class="status ok">Your time' + (ok.length > 1 ? 's show' : ' shows') + ' as <b>Requested</b> on the schedule. Nothing is booked or charged until staff approve it.</div>' +
          '<ul><li>' + esc(iceName(this.cfg, p.ice)) + ', ' + range(p.start, p.end) + '</li><li>' + ok.map(c => esc(dayName(c.date, { weekday: 'short', month: 'short', day: 'numeric' }))).join(', ') + '</li><li>' + (p.lockersNeeded ? p.lockersNeeded + ' locker room' + (p.lockersNeeded > 1 ? 's' : '') + ', assigned by staff when they approve' : 'No locker room') + '</li><li>Price shown: ' + esc(tot) + '</li></ul>' +
          '<p>What happens next: staff check the request, assign your locker room' + (p.lockersNeeded > 1 ? 's' : '') + ', and reply by ' + (s.email ? 'email' : 'phone') + '.</p><div class="dlg-foot"><button class="primary" data-act="close" autofocus>Done</button></div>');
        this.announce('Request sent. Reference ' + ref);
      } else {
        this.closeDialog(); this.msg = { kind: 'ok', html: 'Booked: ' + esc(s.group) + ', ' + ok.length + ' date' + (ok.length > 1 ? 's' : '') + '.' }; this.date = ok[0].date; this.render();
      }
    }

    /* ----- Staff: approve, decline, details, move ----- */
    openApprove(sid) {
      const g = this.store.series(sid).filter(b => b.status === 'requested'); if (!g.length) return;
      const b = g[0], auto = Engine.freeLockers(b, this.store.all, this.cfg).slice(0, b.lockersNeeded);
      this.openDialog(this.head('Approve ' + esc(b.label)) + '<p>' + (g.length > 1 ? g.length + ' dates, first on ' : '') + esc(dayName(b.date)) + ', ' + range(b.start, b.end) + ', ' + esc(iceName(this.cfg, b.ice)) + '.</p>' +
        '<form data-form="approve" data-s="' + esc(sid) + '"><fieldset><legend>Locker rooms for this booking</legend><p class="hint">They asked for ' + b.lockersNeeded + '. We picked free rooms for you. Rooms taken at this time are greyed out.' + (g.length > 1 ? ' On other dates we keep these rooms when free, or pick another free room.' : '') + '</p>' + this.lockerChecks(b, auto) + '</fieldset>' +
        '<div id="dres" role="alert"></div><div class="dlg-foot"><button type="button" data-act="close">Cancel</button><button class="primary" type="submit" autofocus>Approve ' + (g.length > 1 ? 'all ' + g.length + ' dates' : '') + '</button></div></form>');
    }
    doApprove(sid, rooms) {
      const g = this.store.series(sid).filter(b => b.status === 'requested'), list = this.store.all.filter(b => !g.includes(b)), edited = [], fails = [];
      for (const b of g) {
        const pick = this.allocate(b, rooms, rooms.length, list);
        if (!pick) { const o = Engine.lockOcc(b, this.cfg); fails.push(dayName(b.date, { weekday: 'short', month: 'short', day: 'numeric' }) + ': not enough free locker rooms ' + range(o[0], o[1]) + '.'); continue; }
        const nb = Object.assign({}, b, { status: 'approved', lockers: pick, lockersNeeded: pick.length }); edited.push(nb); list.push(nb);
      }
      const out = this.$dlg.querySelector('#dres');
      if (fails.length) { out.innerHTML = '<div class="status bad">Nothing was approved. ' + fails.map(esc).join(' ') + ' Pick fewer rooms or decline those dates.</div>'; return; }
      const res = this.store.replace(edited);
      if (!res.ok) { out.innerHTML = '<div class="status bad">' + res.problems.map(p => p.clashes.map(x => esc(Engine.explain(x, this.cfg))).join(' ')).join('<br>') + '</div>'; return; }
      const b = edited[0], roomsTxt = b.lockers.map(i => this.cfg.lockerRooms[i]).join(' and ') || 'no locker room';
      this.store.note({ to: b.contact.email || b.contact.phone, subject: 'Approved: ' + b.label, text: edited.length + ' date' + (edited.length > 1 ? 's' : '') + ' from ' + dayName(b.date) + ', ' + range(b.start, b.end) + '. Your room: ' + roomsTxt + '.' });
      this.store.commit(); this.closeDialog();
      this.msg = { kind: 'ok', html: 'Approved ' + esc(b.label) + ' (' + edited.length + ' date' + (edited.length > 1 ? 's' : '') + '). Rooms: ' + esc(roomsTxt) + '. The public schedule and locker board now show it.' };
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
      const g = this.store.series(sid).filter(b => b.status === 'requested');
      g.forEach(b => { b.status = 'declined'; b.declineReason = reason.trim(); });
      this.store.note({ to: g[0].contact.email || g[0].contact.phone, subject: 'Not approved: ' + g[0].label, text: 'Reason: ' + reason.trim() + ' The time is open again for anyone to request.' });
      this.store.commit(); this.closeDialog();
      this.msg = { kind: 'info', html: 'Declined ' + esc(g[0].label) + '. The renter notice includes your reason. The time is open again.' }; this.render();
    }
    openDetail(id, note) {
      const b = this.store.byId(id); if (!b) return;
      const c = this.cfg, ser = this.store.series(b.seriesId).filter(x => Engine.live(x) && x.date >= todayKey());
      const p = this.priceOf(b);
      let h = this.head(esc(b.label)) + (note ? '<div class="status ' + note.kind + '" role="alert">' + note.html + '</div>' : '') +
        '<div class="req" style="border-color:' + (b.status === 'requested' ? 'var(--_held-ink)' : 'var(--_line)') + '"><dl>' +
        '<dt>Status</dt><dd>' + (b.status === 'requested' ? 'Requested, waiting for staff' : b.status === 'approved' ? 'Approved' : esc(b.status)) + '</dd>' +
        '<dt>When</dt><dd>' + esc(dayName(b.date)) + ', ' + range(b.start, b.end) + ' + ' + c.buffers.post + ' min ' + esc(c.buffers.postLabel.toLowerCase()) + '</dd>' +
        '<dt>Ice</dt><dd>' + esc(iceName(c, b.ice)) + '</dd>' +
        '<dt>Locker rooms</dt><dd>' + ((b.lockers || []).length ? b.lockers.map(i => esc(c.lockerRooms[i])).join(', ') + ' (' + range(...Engine.lockOcc(b, c)) + ')' : (b.lockersNeeded ? b.lockersNeeded + ' needed, not yet assigned' : 'None')) + '</dd>' +
        (b.gathering ? '<dt>' + esc(c.gatheringRoom.name) + '</dt><dd>' + b.gathering.hours + ' hr ' + b.gathering.when + '</dd>' : '') +
        '<dt>Renter</dt><dd>' + esc(this.rt(b.renterType).label) + (b.activity ? ', ' + esc(b.activity) : '') + (b.skaters ? ', ' + b.skaters + ' skaters' : '') + '</dd>' +
        '<dt>Contact</dt><dd>' + esc(b.contact.name || 'None') + (b.contact.phone ? ', ' + esc(b.contact.phone) : '') + (b.contact.email ? ', ' + esc(b.contact.email) : '') + '</dd>' +
        (b.notes ? '<dt>Notes</dt><dd>' + esc(b.notes) + '</dd>' : '') + '<dt>Price</dt><dd>' + money(p.per) + ' (sample rate)</dd>' +
        (ser.length > 1 ? '<dt>Series</dt><dd>' + ser.length + ' upcoming dates</dd>' : '') + '</dl>' +
        (b.status === 'requested' ? '<div class="acts"><button class="primary" data-act="approve" data-s="' + esc(b.seriesId) + '">Approve and assign rooms</button><button data-act="decline" data-s="' + esc(b.seriesId) + '">Decline</button></div>' : '') + '</div>';
      h += '<form data-form="move1" data-id="' + b.id + '"><fieldset><legend>Move this date</legend><div class="row"><label>Date<input type="date" name="date" value="' + b.date + '"></label><label>Start<select name="start">' + this.timeOptions(b.start, c.open, c.close - (b.end - b.start)) + '</select></label>' +
        '<label>Ice<select name="ice">' + ['full', '1a', '1b'].map(v => '<option value="' + v + '"' + (v === b.ice ? ' selected' : '') + '>' + esc(iceName(c, v)) + '</option>').join('') + '</select></label></div><button type="submit">Move this date</button></fieldset></form>';
      if (b.status === 'approved') h += '<form data-form="rooms" data-id="' + b.id + '"><fieldset><legend>Locker rooms on this date</legend>' + this.lockerChecks(b, b.lockers || [], new Set([b.id])) + '<button type="submit">Save rooms</button></fieldset></form>';
      if (ser.length > 1) h += '<form data-form="shift" data-s="' + esc(b.seriesId) + '"><fieldset><legend>Whole series (' + ser.length + ' upcoming dates)</legend><div class="row"><label>Shift every date by<select name="delta">' +
        [-60, -45, -30, -15, 15, 30, 45, 60].map(d => '<option value="' + d + '"' + (d === 30 ? ' selected' : '') + '>' + (d > 0 ? '+' : '−') + Math.abs(d) + ' min (' + (d > 0 ? 'later' : 'earlier') + ')</option>').join('') + '</select></label></div>' +
        '<div class="acts" style="display:flex;gap:.5rem;flex-wrap:wrap"><button type="submit">Move whole series</button><button type="button" class="danger" data-act="cancelseries" data-s="' + esc(b.seriesId) + '">Cancel whole series</button></div><div id="sres" role="alert"></div></fieldset></form>';
      h += '<div class="dlg-foot"><button type="button" class="danger" data-act="cancel1" data-id="' + b.id + '">Cancel this date</button><button type="button" data-act="close">Close</button></div>';
      this.openDialog(h);
    }
    /** Move one booking. Keeps its rooms when free, else picks another free room, else blocks. */
    relocate(b, patch, list, ignore) {
      const nb = Object.assign({}, b, patch);
      const need = (b.lockers || []).length;
      if (need) { const pick = this.allocate(nb, b.lockers, need, list, ignore); if (!pick) return { nb, fail: 'not enough free locker rooms ' + range(...Engine.lockOcc(nb, this.cfg)) }; nb.lockers = pick; }
      return { nb };
    }
    tryMove(b, patch) {
      const { nb, fail } = this.relocate(b, patch, this.store.all, new Set([b.id]));
      const where = esc(dayName(nb.date, { weekday: 'short', month: 'short', day: 'numeric' })) + ' ' + range(nb.start, nb.end);
      if (fail) return { ok: false, html: 'Not moved. ' + where + ': ' + esc(fail) + '.' };
      const res = this.store.replace([nb]);
      if (!res.ok) {
        const why = res.problems[0].clashes.map(x => esc(Engine.explain(x, this.cfg))).join(' ');
        const near = Engine.nearestOpen(Object.assign({}, nb, { lockersNeeded: 0 }), this.store.all, this.cfg, new Set([b.id]));
        return { ok: false, html: 'Not moved. ' + why + (near != null ? ' Nearest open start for this length: ' + fmt(near) + '.' : '') };
      }
      const moved = (b.lockers || []).join() !== (nb.lockers || []).join() ? ' Locker room changed to ' + nb.lockers.map(i => esc(this.cfg.lockerRooms[i])).join(', ') + ' because the old room was taken.' : '';
      if (b.status === 'approved') this.store.note({ to: b.contact.email || b.contact.phone || 'renter', subject: 'Time changed: ' + b.label, text: 'Now ' + dayName(nb.date) + ', ' + range(nb.start, nb.end) + ', ' + iceName(this.cfg, nb.ice) + '.' });
      this.store.commit();
      return { ok: true, html: 'Moved ' + esc(b.label) + ' to ' + where + ', ' + esc(iceName(this.cfg, nb.ice)) + '.' + moved };
    }
    shiftSeries(sid, delta, onlyClear) {
      const ser = this.store.series(sid).filter(x => Engine.live(x) && x.date >= todayKey());
      const ignore = new Set(ser.map(x => x.id)), list = this.store.all.filter(x => !ignore.has(x.id)), edited = [], fails = [];
      for (const b of ser) {
        const r = this.relocate(b, { start: b.start + delta, end: b.end + delta }, list, ignore);
        let why = r.fail || '';
        if (!why) { const cl = Engine.conflicts(r.nb, list, this.cfg); if (cl.length) why = Engine.explain(cl[0], this.cfg); else if (r.nb.start < this.cfg.open || r.nb.end > this.cfg.close) why = 'outside rink hours'; }
        if (why) fails.push({ b, why }); else { edited.push(r.nb); list.push(r.nb); }
      }
      const out = this.$dlg.querySelector('#sres');
      if (fails.length && !onlyClear) {
        if (out) out.innerHTML = '<div class="status bad"><b>Nothing moved yet.</b> ' + fails.length + ' of ' + ser.length + ' dates would clash:<ul>' + fails.slice(0, 5).map(f => '<li>' + esc(dayName(f.b.date, { weekday: 'short', month: 'short', day: 'numeric' })) + ': ' + esc(f.why) + '</li>').join('') + '</ul>' +
          (edited.length ? '<button type="button" data-act="shiftclear" data-s="' + esc(sid) + '" data-delta="' + delta + '">Move the ' + edited.length + ' clear dates only</button>' : '') + '</div>';
        return;
      }
      const res = this.store.replace(edited);
      if (!res.ok) { if (out) out.innerHTML = '<div class="status bad">Not moved. Something changed. Try again.</div>'; return; }
      this.store.note({ to: ser[0].contact.email || ser[0].contact.phone || 'renter', subject: 'Series moved: ' + ser[0].label, text: edited.length + ' dates moved ' + (delta > 0 ? delta + ' min later' : -delta + ' min earlier') + '.' });
      this.store.commit(); this.closeDialog();
      this.msg = { kind: 'ok', html: 'Moved ' + edited.length + ' date' + (edited.length > 1 ? 's' : '') + ' of ' + esc(ser[0].label) + ' ' + (delta > 0 ? delta + ' minutes later' : -delta + ' minutes earlier') + ' in one step.' + (fails.length ? ' ' + fails.length + ' clashing date' + (fails.length > 1 ? 's were' : ' was') + ' left as is.' : '') };
      this.render();
    }
    cancel(ids, label) {
      ids.forEach(id => { const b = this.store.byId(id); if (b) b.status = 'cancelled'; });
      const b = this.store.byId(ids[0]);
      this.store.note({ to: b.contact.email || b.contact.phone || 'renter', subject: 'Cancelled: ' + b.label, text: ids.length + ' date' + (ids.length > 1 ? 's' : '') + ' cancelled by the rink.' });
      this.store.commit(); this.closeDialog(); this.msg = { kind: 'info', html: 'Cancelled ' + esc(label) + ' (' + ids.length + ' date' + (ids.length > 1 ? 's' : '') + '). The time is open again.' }; this.render();
    }

    /* ----- Events ----- */
    onClick(e) {
      if (this._suppress) { this._suppress = false; if (e.target.closest('.blk')) { e.preventDefault(); return; } }
      const t = e.target.closest('[data-act]'); if (!t) return;
      const a = t.dataset.act, d = t.dataset;
      const go = () => { this.msg = null; this.render(); };
      switch (a) {
        case 'new': return this.openReq({});
        case 'req': return this.openReq({ date: d.d, start: +d.s, ice: d.ice, fromCell: t.classList.contains('cell') });
        case 'prev': this.date = addDays(this.date, this.view === 'week' ? -7 : -1); return go();
        case 'next': this.date = addDays(this.date, this.view === 'week' ? 7 : 1); return go();
        case 'today': this.date = todayKey(); return go();
        case 'view': this.view = d.v; return go();
        case 'goday': case 'goto': this.date = d.d; this.view = 'day'; return go();
        case 'reset': this.store.reset(); this.msg = { kind: 'info', html: 'Demo data reset to the sample week.' }; return this.render();
        case 'signout': sessionStorage.removeItem('rs-staff'); return go();
        case 'approve': return this.openApprove(d.s);
        case 'decline': return this.openDecline(d.s);
        case 'open': return this.openDetail(d.id);
        case 'close': return this.closeDialog();
        case 'forget': localStorage.removeItem('rink-schedule-renter'); this.$dlg.querySelectorAll('input[name=name],input[name=phone],input[name=email],input[name=group]').forEach(i => { i.value = ''; }); t.parentNode.removeChild(t); return;
        case 'usestart': { const sel = this.$dlg.querySelector('select[name=start]'); sel.value = d.s; this.updateReq(); sel.focus(); return; }
        case 'chip': { const ta = this.$dlg.querySelector('textarea[name=reason]'); ta.value = d.t; ta.focus(); return; }
        case 'shiftclear': return this.shiftSeries(d.s, +d.delta, true);
        case 'cancel1': { const b = this.store.byId(d.id); return this.cancel([d.id], b.label); }
        case 'cancelseries': { const ser = this.store.series(d.s).filter(x => Engine.live(x) && x.date >= todayKey()); return this.cancel(ser.map(x => x.id), ser[0].label); }
      }
    }
    onInput(e) { if (e.target.closest('form[data-form=req]')) this.updateReq(); }
    onSubmit(e) {
      const f = e.target; e.preventDefault();
      const k = f.dataset.form;
      if (k === 'req') return this.submitReq();
      if (k === 'pw') { sessionStorage.setItem('rs-staff', 'code'); this.signErr = ''; return this.render(); }
      if (k === 'code') { if (f.elements.code.value.trim() === this.cfg.demoStaffCode) { sessionStorage.setItem('rs-staff', 'yes'); } else this.signErr = 'That code did not match. Try again.'; return this.render(); }
      if (k === 'approve') return this.doApprove(f.dataset.s, [...f.querySelectorAll('input[name=room]:checked')].map(x => +x.value));
      if (k === 'decline') return this.doDecline(f.dataset.s, f.elements.reason.value);
      if (k === 'move1') {
        const b = this.store.byId(f.dataset.id), start = +f.elements.start.value;
        const r = this.tryMove(b, { date: f.elements.date.value, start, end: start + (b.end - b.start), ice: f.elements.ice.value });
        if (r.ok) { this.closeDialog(); this.msg = { kind: 'ok', html: r.html }; this.date = f.elements.date.value; this.render(); } else this.openDetail(b.id, { kind: 'bad', html: r.html });
        return;
      }
      if (k === 'rooms') {
        const b = this.store.byId(f.dataset.id), rooms = [...f.querySelectorAll('input[name=room]:checked')].map(x => +x.value);
        const res = this.store.replace([Object.assign({}, b, { lockers: rooms, lockersNeeded: rooms.length })]);
        if (!res.ok) return this.openDetail(b.id, { kind: 'bad', html: res.problems[0].clashes.map(x => esc(Engine.explain(x, this.cfg))).join(' ') });
        this.closeDialog(); this.msg = { kind: 'ok', html: esc(b.label) + ' now has ' + (rooms.length ? rooms.map(i => esc(this.cfg.lockerRooms[i])).join(', ') : 'no locker room') + '.' }; return this.render();
      }
      if (k === 'shift') return this.shiftSeries(f.dataset.s, +f.elements.delta.value, false);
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
        this.msg = { kind: r.ok ? 'ok' : 'bad', html: r.html }; this.render(); this.announce(r.ok ? 'Moved' : 'Not moved');
      };
      el.addEventListener('pointermove', mv); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    }
  }
  customElements.define('rink-schedule', RinkSchedule);
})();
