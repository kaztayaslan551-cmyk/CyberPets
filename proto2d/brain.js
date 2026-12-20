"use strict";
// ============================================================
//  CyberPets brain — decides WHAT the pet shows (docs/STATE_LOGIC.md).
//  Pure logic: no drawing, no I/O. This is the part that gets ported to the
//  ESP32-P4 firmware. Input: raw data from the PC. Output: a decision.
//
//  raw = { agents: [{ id, name, status, kind? }], load: 0..100, gpu?: 0..100, throttle?: bool, power }
//    kind: which assistant it is ('claude', ...), only for the icon on the side panel
//    status: 'idle' | 'thinking' | 'waiting' | 'done'
//    power:  'on' | 'sleep' | 'off' | 'crash'
// ============================================================
(function () {
  const DEFAULTS = {
    thinkDelay: 1.5,      // s an agent must think before the pet shows it (no flicker on short bursts)
    thinkHold: 3,         // s "thinking" stays after the agent went idle
    doneGather: 1.2,      // s to wait for more "done" events so they play as one
    doneCooldown: 25,     // s minimum between two celebrations
    waitRenudge: 90,      // s without an answer -> remind again
    awayAfter: 120,       // s without any keyboard / mouse input: the user is away; the first input = back
    // PC load -> 3 discrete glow levels (0 calm, 1 working hard, 2 at the limit). Only long load counts,
    // levels go down later than they come up and one step at a time, so the pet never flickers orange/white.
    loadTau: 5,           // s, smoothing of the load (max of CPU and GPU)
    l1On: 70,  l1For: 45,   // level 1: load above 70% for 45 s
    l2On: 85,  l2For: 150,  // level 2: above 85% for 2.5 min (or throttling for throttleFor s)
    throttleFor: 10,
    l2Off: 70, l1Off: 50, offFor: 60,   // down a level: below 70% (from 2) / 50% (from 1) for a minute
    minHold: 60,          // s a level stays at least
    heatSpeed: 1,         // simulator only: >1 runs all these timers faster
  };

  class Brain {
    constructor(cfg = {}) {
      this.cfg = Object.assign({}, DEFAULTS, cfg);
      this.agents = new Map();        // id -> per-agent memory
      this.heatRaw = 0;               // smoothed load, %
      this.heatLevel = 0; this.levelSince = -1e9;
      this.l1t = 0; this.l2t = 0; this.thrT = 0; this.offT = 0;   // how long each condition has held, s
      this.pendingDone = [];          // agent ids that finished and wait for a celebration
      this.firstPending = 0;
      this.lastCelebration = -1e9;
      this.waitingSet = new Set();    // agents currently shown as waiting (not acknowledged)
      this.lastNudge = 0;
      this.power = 'on';
      this.userAway = false;
    }

    // the user touched an agent row on the screen (or answered it)
    ack(id) {
      const a = this.agents.get(id);
      if (!a) return;
      if (a.raw === 'waiting') a.waitAck = true;
      if (a.raw === 'done') a.doneSeen = true;
    }

    update(raw, now, dt) {
      const c = this.cfg, events = [];

      // ---- body: load -> glow level ----
      const sp = c.heatSpeed, tdt = dt * sp;
      const load = Math.max(raw.load || 0, raw.gpu || 0);
      this.heatRaw += (load - this.heatRaw) * (1 - Math.exp(-tdt / c.loadTau));
      const L = this.heatRaw, lvl0 = this.heatLevel;
      this.l1t = L >= c.l1On ? this.l1t + tdt : 0;
      this.l2t = L >= c.l2On ? this.l2t + tdt : 0;
      this.thrT = raw.throttle ? this.thrT + tdt : 0;
      this.offT = L < (lvl0 === 2 ? c.l2Off : c.l1Off) ? this.offT + tdt : 0;
      const held = (now - this.levelSince) * sp >= c.minHold;
      if (lvl0 < 2 && (this.l2t >= c.l2For || this.thrT >= c.throttleFor) && (lvl0 === 1 ? held : true)) this.heatLevel = lvl0 === 0 ? 1 : 2;
      else if (lvl0 === 0 && this.l1t >= c.l1For) this.heatLevel = 1;
      else if (lvl0 > 0 && this.offT >= c.offFor && held) this.heatLevel = lvl0 - 1;
      if (this.heatLevel !== lvl0) {
        events.push({ type: 'heatLevel', from: lvl0, to: this.heatLevel });
        this.levelSince = now; this.offT = 0;
      }
      const heat = [0, .67, 1][this.heatLevel];       // glow strength the pet shows

      if (raw.power !== this.power) { events.push({ type: 'power', from: this.power, to: raw.power }); this.power = raw.power; }

      // ---- agents: debounce raw statuses ----
      const seen = new Set();
      for (const r of raw.agents || []) {
        seen.add(r.id);
        let a = this.agents.get(r.id);
        // an agent seen for the first time takes its status as it is: a session that was already finished
        // when the pet started is not celebrated
        if (!a) { a = { id: r.id, name: r.name, raw: r.status === 'done' ? 'done' : 'idle', since: now, thinking: false, idleSince: now, waitAck: false, doneSeen: true }; this.agents.set(r.id, a); }
        a.name = r.name; a.kind = r.kind;
        if (r.status !== a.raw) {
          if (r.status === 'done') { a.doneSeen = false; this.queueDone(a.id, now); }
          if (r.status === 'waiting') a.waitAck = false;
          if (r.status === 'idle') a.idleSince = now;
          a.raw = r.status; a.since = now;
        }
        // shown "thinking": only after thinkDelay, kept for thinkHold after going idle
        if (a.raw === 'thinking') { if (now - a.since >= c.thinkDelay) a.thinking = true; }
        else if (a.raw === 'idle') { if (now - a.idleSince >= c.thinkHold) a.thinking = false; }
        else a.thinking = false;     // waiting / done take over at once
      }
      for (const id of [...this.agents.keys()]) if (!seen.has(id)) this.agents.delete(id);

      const list = [...this.agents.values()];
      const waiting = list.filter(a => a.raw === 'waiting' && !a.waitAck);
      const thinkCount = list.filter(a => a.thinking).length;

      // ---- waiting: intro for the first one, a nod for each new one, re-nudge if ignored ----
      const nowWaiting = new Set(waiting.map(a => a.id));
      const fresh = waiting.filter(a => !this.waitingSet.has(a.id));
      if (fresh.length) {
        events.push({ type: this.waitingSet.size === 0 ? 'waitIntro' : 'waitNod' });
        this.lastNudge = now;
      } else if (waiting.length && now - this.lastNudge > c.waitRenudge) {
        events.push({ type: 'waitNudge' });
        this.lastNudge = now;
      }
      this.waitingSet = nowWaiting;

      // ---- done: gather, then celebrate once (not while someone is waiting, not too often) ----
      this.pendingDone = this.pendingDone.filter(id => this.agents.has(id));
      if (this.pendingDone.length && !waiting.length && this.power === 'on'
          && now - this.firstPending >= c.doneGather && now - this.lastCelebration >= c.doneCooldown) {
        events.push({ type: 'celebrate', count: this.pendingDone.length });
        this.pendingDone = [];
        this.lastCelebration = now;
      }

      // ---- attention: waiting > thinking > idle (celebrate is an event on top) ----
      let attention = waiting.length ? 'waiting' : thinkCount ? 'thinking' : 'idle';
      if (this.power !== 'on') attention = 'idle';

      // ---- the user: away for long (no input), then the first input = back; while waiting he greets you ----
      if (raw.userIdle != null) {
        if (raw.userIdle >= c.awayAfter) this.userAway = true;
        else if (this.userAway && raw.userIdle < 2) {
          this.userAway = false;
          if (attention === 'waiting') events.push({ type: 'userBack' });
        }
      }

      // ---- side panel rows: waiting first, then unseen done, thinking, the rest ----
      const rank = a => (a.raw === 'waiting' && !a.waitAck) ? 0 : (a.raw === 'done' && !a.doneSeen) ? 1 : a.raw === 'thinking' ? 2 : 3;
      const panel = list.slice().sort((x, y) => rank(x) - rank(y)).map(a => ({
        id: a.id, name: a.name, kind: a.kind,
        status: a.raw === 'waiting' ? (a.waitAck ? 'acked' : 'waiting') : a.raw === 'done' ? (a.doneSeen ? 'idle' : 'done') : a.raw,
      }));

      return {
        attention, thinkCount, heat, userAway: this.userAway, heatRaw: this.heatRaw, heatLevel: this.heatLevel, power: this.power, events, panel,
        heatWhy: this.heatWhy(),
        pendingDone: this.pendingDone.length,
        cooldownLeft: Math.max(0, c.doneCooldown - (now - this.lastCelebration)),
      };
    }

    heatWhy() {                       // what the load logic is waiting for (simulator readout)
      const c = this.cfg, f = (t, n) => `${Math.round(t)}/${n} с`;
      if (this.heatLevel < 2 && this.l2t > 0) return `>${c.l2On}%: ${f(this.l2t, c.l2For)}`;
      if (this.heatLevel < 1 && this.l1t > 0) return `>${c.l1On}%: ${f(this.l1t, c.l1For)}`;
      if (this.heatLevel > 0 && this.offT > 0) return `<${this.heatLevel === 2 ? c.l2Off : c.l1Off}%: ${f(this.offT, c.offFor)}`;
      return '';
    }

    queueDone(id, now) {
      if (!this.pendingDone.length) this.firstPending = now;
      if (!this.pendingDone.includes(id)) this.pendingDone.push(id);
    }
  }

  window.CyberBrain = { Brain, DEFAULTS };
})();
