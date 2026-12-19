"use strict";
// ============================================================
//  CyberPets brain — decides WHAT the pet shows (docs/STATE_LOGIC.md).
//  Pure logic: no drawing, no I/O. This is the part that gets ported to the
//  ESP32-P4 firmware. Input: raw data from the PC. Output: a decision.
//
//  raw = { agents: [{ id, name, status }], load: 0..100, power }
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
    heatTau: 4,           // s, heat follows load like a heatsink
    heatLow: 30,          // heat (load %) where "hot" starts
    heatHigh: 90,         // heat where "hot" is full
  };

  class Brain {
    constructor(cfg = {}) {
      this.cfg = Object.assign({}, DEFAULTS, cfg);
      this.agents = new Map();        // id -> per-agent memory
      this.heatRaw = 0;               // smoothed load, %
      this.pendingDone = [];          // agent ids that finished and wait for a celebration
      this.firstPending = 0;
      this.lastCelebration = -1e9;
      this.waitingSet = new Set();    // agents currently shown as waiting (not acknowledged)
      this.lastNudge = 0;
      this.power = 'on';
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

      // ---- body: heat follows load with inertia ----
      const k = 1 - Math.exp(-dt / c.heatTau);
      this.heatRaw += ((raw.load || 0) - this.heatRaw) * k;
      const heat = Math.max(0, Math.min(1, (this.heatRaw - c.heatLow) / (c.heatHigh - c.heatLow)));

      if (raw.power !== this.power) { events.push({ type: 'power', from: this.power, to: raw.power }); this.power = raw.power; }

      // ---- agents: debounce raw statuses ----
      const seen = new Set();
      for (const r of raw.agents || []) {
        seen.add(r.id);
        let a = this.agents.get(r.id);
        if (!a) { a = { id: r.id, name: r.name, raw: 'idle', since: now, thinking: false, idleSince: now, waitAck: false, doneSeen: true }; this.agents.set(r.id, a); }
        a.name = r.name;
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

      // ---- side panel rows: waiting first, then unseen done, thinking, the rest ----
      const rank = a => (a.raw === 'waiting' && !a.waitAck) ? 0 : (a.raw === 'done' && !a.doneSeen) ? 1 : a.raw === 'thinking' ? 2 : 3;
      const panel = list.slice().sort((x, y) => rank(x) - rank(y)).map(a => ({
        id: a.id, name: a.name,
        status: a.raw === 'waiting' ? (a.waitAck ? 'acked' : 'waiting') : a.raw === 'done' ? (a.doneSeen ? 'idle' : 'done') : a.raw,
      }));

      return {
        attention, thinkCount, heat, heatRaw: this.heatRaw, power: this.power, events, panel,
        pendingDone: this.pendingDone.length,
        cooldownLeft: Math.max(0, c.doneCooldown - (now - this.lastCelebration)),
      };
    }

    queueDone(id, now) {
      if (!this.pendingDone.length) this.firstPending = now;
      if (!this.pendingDone.includes(id)) this.pendingDone.push(id);
    }
  }

  window.CyberBrain = { Brain, DEFAULTS };
})();
