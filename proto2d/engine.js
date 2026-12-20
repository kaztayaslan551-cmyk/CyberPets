"use strict";
// ============================================================
//  CyberPets 2D engine — shared by every character.
//  Virtual space (gradient, nebulae, motes), floating, breathing,
//  blinks, gaze, boost / spin actions, page layout and debug buttons.
//
//  A character file only describes how the pet looks:
//    CyberPet.start({ R, CY, ..., draw(g) { ... }, update(p, dt) { ... } })
//  Everything is procedural: no sprites, no generated frames.
// ============================================================
(function () {
  const W = 1024, H = 600, TAU = Math.PI * 2;
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const PONDER_EVERY = [2, 3, 3, 4, 4, 5];   // thinking: pondering comes after this many reading segments (random pick)
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const easeIn = t => t * t;
  const easeOut = t => 1 - (1 - t) * (1 - t) * (1 - t);
  const easeInOut = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  // damped spring: k = stiffness, d = damping
  const S = (x = 0) => ({ x, v: 0 });
  function spring(s, target, k, d, dt) { s.v += (k * (target - s.x) - d * s.v) * dt; s.x += s.v * dt; }

  const CSS = `
    :root { color-scheme: dark; }
    html, body { margin: 0; height: 100%; background: #08090d; font: 14px/1.4 system-ui, -apple-system, "Segoe UI", sans-serif; color: #c9cee0; }
    body { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; }
    .screen { width: min(96vw, calc((100vh - 90px) * 1024 / 600)); aspect-ratio: 1024 / 600; border-radius: 14px; overflow: hidden;
              box-shadow: 0 0 0 10px #17191f, 0 0 0 11px #262a35, 0 20px 60px rgba(0,0,0,.6); }
    canvas { width: 100%; height: 100%; display: block; }
    .bar { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; align-items: center; }
    button { background: #191c27; color: #dfe3f2; border: 1px solid #2c3142; border-radius: 8px; padding: 6px 12px; font: inherit; cursor: pointer; }
    button:hover { background: #222738; }
    button.on { background: #3a4470; border-color: #5664a0; }
    .fps { opacity: .5; font-variant-numeric: tabular-nums; min-width: 60px; text-align: right; }
    body.kiosk { background: #000; gap: 0; cursor: none; overflow: hidden; }
    body.kiosk .screen { width: min(100vw, calc(100vh * 1024 / 600)); border-radius: 0; box-shadow: none; }
    body.kiosk .bar { display: none; }`;

  function start(character) {
    const ch = Object.assign({
      R: 150, CY: 292,
      breath: .034,                                   // breathing squash amplitude
      sleepy: .62,                                    // how far a "sleepy" blink closes the eyes
      stretch: { k: .00019, min: -.06, max: .085 },   // body stretch from vertical speed
      glow: { dy: 58, w: 1.05 },                      // levitation glow under the pet
      aura: { dy: 0, r: 1.75 },                       // soft aura behind the pet (in R)
      buttons: [],                                    // extra debug buttons: [label, fn(pet)]
      kiosk: false,                                   // full window, no frame / buttons (the real 7" screen)
    }, character);

    // ---------- page ----------
    const style = document.createElement('style'); style.textContent = CSS; document.head.appendChild(style);
    const screen = document.createElement('div'); screen.className = 'screen';
    const cvs = document.createElement('canvas'); screen.appendChild(cvs);
    const bar = document.createElement('div'); bar.className = 'bar';
    document.body.append(screen, bar);
    if (ch.kiosk) document.body.classList.add('kiosk');
    const ctx = cvs.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    cvs.width = W * dpr; cvs.height = H * dpr;

    // ---------- state ----------
    const R = ch.R, CX = W / 2, CY = ch.CY;
    const p = {
      T: 0, speed: 1, R, CX, CY,
      lookX: S(), lookY: S(),        // eyes (fast, leading)
      headX: S(), headY: S(),        // face (slower, follow-through)
      squash: S(),                   // + = stretch, - = squash (jelly wobble)
      lift: S(),                     // extra vertical offset for boosts (underdamped = floaty)
      gaze: { x: 0, y: 0 }, micro: { x: 0, y: 0 },
      nextGaze: 1.5, nextMicro: .5, nextBlink: 1.2, nextAction: rand(8, 13),
      blinks: [],
      act: { phase: 'idle', t0: 0, spin: false, dir: 1 },
      spin: { on: false, t0: 0, dir: 1 },
      spinB: S(),                    // body turn angle (spring = weight); 0 at rest
      // each eye is "loose" on the face: it follows the body with its own spring (overlap / follow-through).
      // left and right have different springs, so they lag and settle out of sync.
      eyes: [{ yaw: S(), dy: S() }, { yaw: S(), dy: S() }],
      x: CX, y: CY, velX: 0, velY: 0,
      // what the pet should show — set from outside (brain.js) via p.setMood / p.trigger
      mood: { attention: 'idle', thinkCount: 0, heat: 0, power: 'on' },
      thinkVis: S(), waitK: S(), sleepK: S(), offK: S(), crashK: S(), heatK: S(), zoom: S(1),
      breathPh: 0, fx: [], nextZ: 0, celebrateQueued: 0, wr: null,   // wr: the waiting ring
      patT: 0, patRate: S(1),        // clock of the rings' gap pattern (nearly stops while waiting)
      // thinking: concentration (concK), squint, head tilt, reading pattern, variations, absorbed particles
      concK: S(), squint: S(), tilt: S(), thinkSide: 1, readStep: 0, readLine: 0,
      nextThinkVar: 0, tiltUntil: 0, tiltDir: 1, hmmUntil: 0, wasThinking: false,
      readPhase: 'read', readUntil: 0, turnUntil: 0, segLeft: 2, wasReading: false, unsquintAt: 0,
      readSlow: false, burstUntil: 0, nextBurst: 0,      // reading speed: fast by default, rare slow segments, bursts
      wide: S(), ringSlow: S(1),
      absorb: [], flashes: [], nextAbsorb: 0,
      cel: null,                                      // "done" celebration
      greet: null, joy: S(),   // you are back (after a long time away): he turns to you, ^^ and a hop
      hop: null, hopY: 0, hopS: S(), hopAcc: 0, puzzle: null, puzzleK: S(), puzzleSide: 1,   // waiting 15 s: hops to catch your eye, then a puzzled face
      peek: null, waitQueued: null, peekZ: S(), peekY: 0, peekMove: null, peekK: S(),   // long wait: up to the camera
    };
    // yaw spring (k, d), vertical spring (kd, dd), how much the eye is thrown by body acceleration (g)
    const EYE = [{ k: 1000, d: 19, kd: 210, dd: 11, g: .22 }, { k: 600, d: 16, kd: 160, dd: 9, g: .17 }];

    // ---------- behaviour ----------
    function pickGaze(force) {
      const r = Math.random();
      let nx, ny, hold;
      const m = p.mood;
      if (!force && m.power === 'sleep') { p.gaze = { x: 0, y: .5 }; p.nextGaze = p.T + 2; return; }
      if (!force && m.attention === 'waiting' && m.power === 'on') {
        // looks at you, but alive: the eyes wander a little around you (the head stays put, see headX);
        // after ~30 s of waiting, now and then a calm look to the side, as if looking out for you
        const long = p.wr && p.T - p.wr.t0 > 30, back = Math.abs(p.gaze.x) > .3;
        if (long && !back && Math.random() < .3) {
          p.gaze = { x: (Math.random() < .5 ? -1 : 1) * rand(.45, .7), y: rand(-.25, .1) }; p.nextGaze = p.T + rand(1.2, 2.2);
          if (Math.random() < .4) startBlink('quick');
        } else {
          p.gaze = { x: rand(-.14, .14), y: rand(-.1, .08) }; p.nextGaze = p.T + rand(.7, 2.2);
        }
        return;
      }
      if (!force && m.attention === 'thinking' && m.power === 'on') {  // concentrated: up and aside, no wandering
        p.gaze = { x: p.thinkSide * rand(.42, .58), y: rand(-.5, -.38) }; p.nextGaze = p.T + rand(6, 12); return;
      }
      if (force) { nx = (p.gaze.x > 0 ? -1 : 1) * rand(.75, .95); ny = rand(-.2, .3); hold = rand(1.6, 2.4); }
      else if (r < .45) { nx = rand(-.12, .12); ny = rand(-.08, .1); hold = rand(2.2, 4.5); }   // look at the viewer
      else if (r < .85) { nx = rand(-.7, .7); ny = rand(-.45, .4); hold = rand(1.2, 3); }
      else { nx = (Math.random() < .5 ? -1 : 1) * rand(.75, .95); ny = rand(-.3, .35); hold = rand(1.2, 2); }
      const jump = Math.hypot(nx - p.gaze.x, ny - p.gaze.y);
      if (jump > .55 && Math.random() < .6) startBlink('quick');   // blink on big gaze shifts
      p.gaze = { x: nx, y: ny };
      p.nextGaze = p.T + hold;
    }

    function startBlink(type, force) {              // force: a blink the acting needs (not skipped if one was just done)
      const b = p.blinks;
      if (!force && b.length && p.T - b[b.length - 1].t0 < .35) return;
      b.push({ t0: p.T, type });
      p.nextBlink = p.T + (p.concK.x > .5 ? rand(5, 9) : rand(2.4, 5.8));
    }
    function quick(t) {
      if (t < 0) return 0;
      if (t < .075) return easeIn(t / .075);
      if (t < .11) return 1;
      if (t < .28) return 1 - easeOut((t - .11) / .17);
      return 0;
    }
    function blinkClosure() {                       // 0 = open, 1 = closed
      let c = 0;
      p.blinks = p.blinks.filter(b => p.T - b.t0 < 1.6);
      const sl = ch.sleepy;
      for (const b of p.blinks) {
        const t = p.T - b.t0;
        let v = 0;
        if (b.type === 'quick') v = quick(t);
        else if (b.type === 'double') v = Math.max(quick(t), quick(t - .24));
        else if (b.type === 'slow') v = t < .16 ? easeIn(t / .16) : t < .24 ? 1 : t < .56 ? 1 - easeOut((t - .24) / .32) : 0;
        else if (b.type === 'sleepy') v = t < .3 ? sl * easeInOut(t / .3) : t < .95 ? sl : t < 1.35 ? sl * (1 - easeInOut((t - .95) / .4)) : 0;
        c = Math.max(c, v);
      }
      return c;
    }

    function startAction(withSpin) {
      if (p.act.phase !== 'idle') return;
      p.act.phase = 'antic'; p.act.t0 = p.T;
      p.act.spin = withSpin; p.act.dir = Math.random() < .5 ? -1 : 1;
    }
    // spin: the target angle only says where to go; the spring on spinB adds the weight
    // (slow start after a small wind-up, a fast turn, a soft overshoot and settle at the end)
    const SPIN_WIND = .24, SPIN_DRIVE = .34;
    function spinTarget() {
      if (!p.spin.on) return 0;
      const t = p.T - p.spin.t0, dir = p.spin.dir;
      if (t < SPIN_WIND) return -dir * .3 * easeInOut(t / SPIN_WIND);             // wind-up: a little the other way
      return dir * (-.3 + (TAU + .3) * easeIn(clamp((t - SPIN_WIND) / SPIN_DRIVE, 0, 1)));
    }

    // "What's happening to me?": one glance down and a bit aside, a small head turn, a second glance down to the
    // other side, then back. Sometimes only the one side. Normal eye shape (no squint), the head tilts with it.
    function startSelfLook(T) {
      p.selfLookDone = true;
      const s = Math.random() < .5 ? -1 : 1, both = Math.random() < .68;
      const steps = [{ at: .25, x: s * rand(.26, .38), y: rand(.56, .68), tilt: s * .06 }];
      if (both) steps.push({ at: rand(1.15, 1.35), x: -s * rand(.34, .46), y: rand(.46, .58), tilt: -s * .07, blink: Math.random() < .5 });
      steps.push({ at: both ? rand(2.15, 2.4) : rand(1.5, 1.8), end: true });
      p.selfLook = { t0: T, steps, i: 0, tilt: 0 };
      if (!p.wasReading) startBlink('quick', true);   // out of a squint the usual blink-and-unsquint does it
    }
    function updateSelfLook(T) {
      const sl = p.selfLook, st = sl.steps[sl.i];
      if (!st || T - sl.t0 < st.at) return;
      sl.i++;
      if (st.end) {
        p.selfLook = null; p.nextGaze = T + .05;
        p.settleUntil = T + .9;                        // glide back first; crisp reading saccades only once there
        if (Math.random() < .6) startBlink('quick');
        if (p.mood.attention === 'thinking') { p.readPhase = 'scan'; p.readUntil = T + rand(1.5, 3); p.readStep = 0; }
        return;
      }
      if (st.blink) startBlink('quick', true);
      p.gaze = { x: st.x, y: st.y }; p.nextGaze = T + 99; sl.tilt = st.tilt;
    }

    function update(dt) {
      p.T += dt;
      const T = p.T, act = p.act;

      if (p.selfLook) updateSelfLook(T);              // load: "what's happening to me?" glance
      else if (p.greet) updateGreet(T);               // you are back: a happy hello
      else if (p.peek) updatePeek(T);                 // long wait: peering out of the camera
      else if (p.hop || p.puzzle) updateHop(T);       // waiting: hops at you, then "huh?"
      else if (T > p.nextGaze && act.phase === 'idle') pickGaze(false);
      if (T > p.nextMicro) {
        if (p.selfLook) { p.micro = { x: 0, y: 0 }; p.nextMicro = T + .3; }
        else if (p.concK.x > .5 && p.readPhase === 'ponder') {   // making sense of it: the gaze is fixed
          p.micro = { x: 0, y: 0 }; p.nextMicro = T + .5;
        } else if (p.concK.x > .5 && T < (p.settleUntil || 0)) {   // gliding back to the text: no word steps yet
          p.micro = { x: 0, y: 0 }; p.nextMicro = p.settleUntil;
        } else if (p.concK.x > .5) {                  // "reading": small steps along a line, then back to its start
          p.readStep++;
          if (p.readStep > 5) { p.readStep = 0; p.readLine = (p.readLine + 1) % 3; }
          p.micro = { x: -.11 + p.readStep * .048, y: -.02 + p.readLine * .02 };
          // reading speed: fast by default ("goes through information very fast"); while squinting it suddenly
          // switches to short bursts of very fast reading; rarely a whole segment at the old, calm pace
          const burst = T < p.burstUntil;
          p.nextMicro = T + (p.readSlow ? (p.readStep ? rand(.22, .36) : rand(.4, .6))
                          : burst ? (p.readStep ? rand(.065, .09) : rand(.1, .13))
                          : (p.readStep ? rand(.11, .17) : rand(.2, .28)));
        } else { p.micro = { x: rand(-.035, .035), y: rand(-.025, .025) }; p.nextMicro = T + rand(.35, .9); }
      }
      const m = p.mood, on = m.power === 'on';
      if (T > p.nextBlink && !p.spin.on && on && !(p.cel && p.cel.happy.x > .05) && !p.greet) {
        const r = Math.random();
        startBlink(p.concK.x > .5 ? (r < .8 ? 'slow' : 'quick') : r < .72 ? 'quick' : r < .88 ? 'double' : 'sleepy');
      }
      // thinking: concentration and its small variations every 20-40 s (look to the other side / tilt / "hmm")
      const thinkingMood = on && m.attention === 'thinking';
      const thinking = thinkingMood && !p.selfLook && !p.cel;   // the reading acting pauses during the self-look / celebration
      if (thinkingMood && !p.wasThinking) {
        p.thinkSide = Math.random() < .5 ? -1 : 1; p.nextGaze = T; p.nextThinkVar = T + rand(12, 22);
        p.readPhase = 'read'; p.readUntil = T + rand(2.5, 6.5); p.segLeft = pick(PONDER_EVERY);
        p.readSlow = false; p.nextBurst = T + rand(.8, 2.5);
      }
      p.wasThinking = thinkingMood;
      // Reading comes in segments: 'read' (with a squint) and 'scan' (normal eyes), in a loose random order and with
      // random lengths. Every 1-3 segments (random) a short 'ponder': the gaze goes a little up and stays, the eyes
      // get a touch taller, the rings slow down; after ~2 s back to reading. Hard to predict on purpose.
      // Every move into and out of 'ponder' happens behind a blink.
      if (thinking && T > p.readUntil && act.phase === 'idle') {
        const r = Math.random();
        if (p.readPhase === 'ponder') {
          p.readPhase = r < .55 ? 'read' : 'scan';
          p.readUntil = T + (p.readPhase === 'read' ? rand(2.5, 6.5) : rand(2, 5));
          p.segLeft = pick(PONDER_EVERY); p.readStep = 0;
          startBlink('quick', true); p.nextGaze = T + .05;          // back to the reading spot
        } else if (--p.segLeft <= 0) {
          p.readPhase = 'ponder'; p.readUntil = T + rand(1.6, 2.8);
          startBlink('quick', true);
          p.gaze = { x: p.thinkSide * rand(.08, .2), y: rand(-.68, -.58) }; p.nextGaze = T + 99;
        } else {
          const next = p.readPhase === 'read' ? (r < .75 ? 'scan' : 'read') : (r < .65 ? 'read' : 'scan');
          p.readPhase = next; p.readUntil = T + (next === 'read' ? rand(2.5, 6.5) : rand(2, 5));
        }
      }
      if (thinking && p.readPhase !== p.lastSeg) {    // a new segment: rarely a calm one, bursts only while squinting
        p.lastSeg = p.readPhase;
        p.readSlow = p.readPhase !== 'ponder' && Math.random() < .1;
        p.burstUntil = 0; p.nextBurst = T + rand(.6, 2.2);
      }
      if (thinking && p.readPhase === 'read' && !p.readSlow && T > p.nextBurst && T > p.burstUntil) {
        p.burstUntil = T + rand(.7, 1.5);             // sudden burst of very fast reading
        p.nextBurst = p.burstUntil + rand(1.2, 3);
        p.nextMicro = T;                              // switch at once, not after the current step
      }
      if (thinking && T > p.nextThinkVar && act.phase === 'idle' && p.readPhase !== 'ponder') {
        const r = Math.random();
        if (r < .4) { p.thinkSide *= -1; p.nextGaze = T + .12; p.turnUntil = T + 1.2; startBlink('slow', true); }   // eyes open up while turning
        else if (r < .75) { p.tiltUntil = T + rand(2.2, 3.6); p.tiltDir = Math.random() < .5 ? -1 : 1; }
        else { p.squash.v -= 1.9; p.hmmUntil = T + .9; }
        p.nextThinkVar = T + rand(20, 40);
      }
      spring(p.concK, thinkingMood && !p.cel ? 1 : 0, 14, 7, dt);
      // out of the squint always through a blink: the eyes change shape while the lids are closed
      const reading = thinking && p.readPhase === 'read' && T > p.turnUntil;
      if (p.wasReading && !reading) {
        const lastB = p.blinks[p.blinks.length - 1];
        if (lastB && lastB.type === 'slow' && T - lastB.t0 < .05) p.unsquintAt = T + .17;   // a slow blink just started
        else { startBlink('quick', true); p.unsquintAt = T + .08; }
      }
      p.wasReading = reading;
      if (p.unsquintAt && T >= p.unsquintAt) { p.squint.x = 0; p.squint.v = 0; p.unsquintAt = 0; }
      if (!p.unsquintAt) spring(p.squint, (reading ? 1 : 0) + (T < p.hmmUntil ? .35 : 0), 26, 8.5, dt);   // into it: slowly
      const pondering = thinking && p.readPhase === 'ponder';
      spring(p.wide, pondering ? 1 : p.greet ? p.greet.wide : p.peek ? p.peek.wide : p.cel && p.cel.phase === 'dive' && !p.cel.watch ? .5 : 0, p.greet ? 300 : 30, p.greet ? 26 : 9, dt);                 // pondering: eyes a touch taller
      spring(p.ringSlow, pondering ? .3 : 1, 4, 4, dt);            // ... and the rings slow down
      spring(p.tilt, p.selfLook ? p.selfLook.tilt : p.peek ? p.peek.tilt : p.puzzle && p.puzzle.on ? -p.puzzleSide * .06 : thinking && T < p.tiltUntil ? p.tiltDir * .11 : 0, 18, 6.5, dt);
      // load: the moment the glow becomes full, once, a short look down at itself
      if (!(on && m.heat >= .99)) p.selfLookDone = false;
      else if (!p.selfLookDone && !p.selfLook && !p.cel && p.heatK.x > .97 && act.phase === 'idle' && !p.spin.on) startSelfLook(T);
      if (p.thinkVis.x > .6 && T > p.nextAbsorb && !p.cel && !p.wr) spawnAbsorb();
      // random boosts / spins only when calm; a queued celebration goes first
      if (act.phase === 'idle' && on && p.celebrateQueued && !p.spin.on && !p.selfLook) {
        if (!p.cel) { if (p.wr) endWait(); startCelebration(); }
        p.celebrateQueued = 0;
      }
      if (T > p.nextAction && act.phase === 'idle' && !p.cel) {
        if (on && m.attention === 'idle') startAction(Math.random() < .4); else p.nextAction = T + rand(5, 9);
      }

      // mood blends (springs, so every state flows into every other)
      // doneSoon: an agent has just finished and the celebration is about to play -- keep the rings, they will dive in
      spring(p.thinkVis, on && (m.thinkCount > 0 || m.doneSoon) ? (m.attention === 'thinking' || m.doneSoon ? 1 : .5) : 0, 30, 11, dt);
      spring(p.waitK, on && m.attention === 'waiting' ? 1 : 0, 40, 12, dt);
      spring(p.sleepK, m.power === 'sleep' ? 1 : 0, 6, 5, dt);
      spring(p.offK, m.power === 'off' ? 1 : 0, 8, 6, dt);
      spring(p.crashK, m.power === 'crash' ? 1 : 0, 30, 10, dt);
      spring(p.heatK, m.heat, 1.2, 2.2, dt);         // the glow builds up / fades over ~6 s
      const heat = clamp(p.heatK.x, 0, 1), sleepK = clamp(p.sleepK.x, 0, 1), offK = clamp(p.offK.x, 0, 1), waitK = clamp(p.waitK.x, 0, 1);

      // waiting: the rings stop and merge into one calm amber ring
      const waitingNow = on && m.attention === 'waiting';
      if (waitingNow && !p.cel) {
        if (!p.wr) { startWait(); p.nextGaze = T + .15; }
        else if (p.wr.phase === 'out') p.wr.phase = p.wr.prev || 'hold';
      } else if (p.wr && p.wr.phase !== 'out') { p.wr.prev = p.wr.phase; p.wr.phase = 'out'; }
      if (p.wr) updateWait(dt);
      // the waiting builds up in steps, then lets go (WAIT_STEPS); a step asked for from outside plays at once
      if (p.waitQueued && T > p.waitQueued.until) p.waitQueued = null;   // asked for, but no waiting came: forget it
      if (!p.peek && !p.hop && !p.puzzle && p.wr && p.wr.phase === 'hold' && T - (RINGS[p.wr.A].wHoldT || T) > .8
          && act.phase === 'idle' && !p.selfLook) {
        const w = p.wr, st = WAIT_STEPS[w.step];
        let kind = null;
        if (p.waitQueued) { kind = p.waitQueued.type; p.waitQueued = null; }
        else if (st && T - w.t0 >= st[0]) {
          kind = st[1];
          do w.step++; while (WAIT_STEPS[w.step] && T - w.t0 >= WAIT_STEPS[w.step][0]);   // missed ones are skipped
        }
        if (kind === 'peek') startPeek(T); else if (kind === 'hop') startHop(T);
      }
      updatePeekMove(T);
      updateHopMotion(T, dt);
      spring(p.peekK, p.peek || p.hop || p.greet ? 1 : p.puzzle && p.puzzle.phase === 'look' ? .35 : 0, 20, 9, dt);   // head follows the eyes (a little while lost)
      spring(p.puzzleK, p.puzzle && p.puzzle.on ? 1 : 0, 170, 20, dt);
      if (p.greet) {                                  // ^^ in quickly; out: a short anticipation (the arcs flatten), then a snap
        const g = p.greet, t = T - g.t0;
        if (t < GREET.look) spring(p.joy, 0, 300, 30, dt);
        else if (t < g.out) spring(p.joy, 1, 380, 34, dt);
        else if (t < g.out + CEL.antic) spring(p.joy, .6, 240, 26, dt);
        else spring(p.joy, 0, 1800, 75, dt);
      }   // "huh?": quick, not a snap
      spring(p.patRate, p.wr ? .05 : 1, 6, 5, dt);
      p.patT += dt * p.patRate.x;

      // occasional action: dip (anticipation) -> boost up -> float back with an underdamped spring
      let sExtra = 0, gy = p.gaze.y, liftTarget = 0;
      if (act.phase === 'antic') {
        const k = clamp((T - act.t0) / .26, 0, 1);
        sExtra = -.12 * easeInOut(k);
        liftTarget = 18;
        gy = -.45;                                    // glance up before the boost
        if (k >= 1) {
          act.phase = 'boost'; act.t0 = T;
          p.lift.v -= 470;
          p.squash.v += 3.2;
          p.eyes.forEach((e, i) => { e.dy.v += 470 * EYE[i].g; });   // the jerk leaves the eyes behind
          if (ch.onBoost) ch.onBoost(p);
          if (act.spin) { p.spin.on = true; p.spin.t0 = T; p.spin.dir = act.dir; p.blinks = []; }
        }
      }
      if (act.phase === 'boost') {
        gy = p.lift.v < -60 ? -.3 : p.gaze.y;
        if (T - act.t0 > 1.6) { act.phase = 'idle'; p.nextAction = T + rand(14, 24); p.nextGaze = T + rand(.3, .8); }
      }
      if (p.cel) { const cm = updateCel(dt); sExtra += cm.s; liftTarget += cm.lift; }

      // breathing: slightly faster inhale, slower exhale; faster and deeper when hot, slow and deep asleep
      const period = 3.9 * (1 - sleepK) + 6 * sleepK;
      p.breathPh = (p.breathPh + dt / period) % 1;
      const ph = p.breathPh;
      const br = ph < .42 ? easeInOut(ph / .42) : 1 - easeInOut((ph - .42) / .58);
      const breath = (br - .5) * ch.breath * (1 + .5 * sleepK);

      // hover: slow, non-repeating drift (sum of incommensurate sines); calmer asleep, lower when asleep / off
      const pk = clamp(p.peekK.x, 0, 1);
      // waiting: he hangs calmer; up at the camera calmer still (tied to the zoom, so it changes as smoothly as he
      // flies: a sudden change of the hover would swing him and the ring sideways, see lean)
      const calm = (1 - .6 * sleepK) * (1 - .45 * waitK) * (1 - .8 * clamp(p.peekZ.x / PEEK.z, 0, 1));
      let hx = (16 * Math.sin(T * .29) + 6 * Math.sin(T * .71 + 1.3)) * calm;
      const hy = (9 * Math.sin(T * TAU / 4.8) + 3 * Math.sin(T * TAU / 2.3 + .7)) * calm + 40 * sleepK + 30 * offK - 10 * waitK;
      if (p.crashK.x > .05) hx += rand(-7, 7) * p.crashK.x;                    // glitch shake

      const liftAcc = 34 * (liftTarget - p.lift.x) - 4.6 * p.lift.v;
      spring(p.lift, liftTarget, 34, 4.6, dt);
      const px = p.x, py = p.y;
      p.x = CX + hx; p.y = CY + hy + p.lift.x + p.peekY + p.hopY;
      if (dt > 0) { p.velX = (p.x - px) / dt; p.velY = (p.y - py) / dt; }
      const sVel = clamp(-p.velY * ch.stretch.k, ch.stretch.min, ch.stretch.max) * (p.hop || p.greet ? .45 : 1);   // vertical speed stretches the body
      // (hops: less, their rhythm is close to the jelly's own and would build it up)

      // reading: crisp saccades — the eyes jump to the next word in ~40 ms and hold still (fixation), instead of
      // gliding; that stop-and-go is what makes it read as "reading"
      const settling = T < (p.settleUntil || 0);
      const crisp = thinking && p.readPhase !== 'ponder' && p.concK.x > .5 && !settling;
      const snap = T < (p.snapUntil || 0);           // noticed you: a sharp turn
      const lk = crisp ? 9000 : snap ? 4000 : settling ? 150 : 520, ld = crisp ? 1.4 * Math.sqrt(9000) : snap ? 1.6 * Math.sqrt(4000) : settling ? 2 * Math.sqrt(150) : 40;   // ~30 ms jumps, then still
      spring(p.lookX, p.gaze.x + p.micro.x, lk, ld, dt);
      spring(p.lookY, gy + p.micro.y, lk, ld, dt);
      const sway = Math.sin(T * .55) * .05 + Math.sin(T * .23 + 1) * .03;
      // the head ends up where the eyes are, only lags; waiting: only the eyes move, the head just idles
      spring(p.headX, p.gaze.x * .9 * (1 - waitK * (1 - pk)) + sway, snap ? 600 : 50, snap ? 36 : 10.5, dt);   // peeking: the head looks around too
      spring(p.headY, gy * .85 * (1 - waitK * (1 - pk)), snap ? 600 : 50, snap ? 36 : 10.5, dt);
      spring(p.squash, breath + sExtra + sVel, 230, 7.5, dt);
      spring(p.zoom, 1 + .04 * waitK - .15 * offK, 120, 14, dt);
      updateFx(dt, heat, sleepK);
      updateAbsorb(dt);
      updateRings(dt);
      updateHud(dt);

      // body turn (spin) with weight, then unwrap the full turn once it has settled
      spring(p.spinB, spinTarget(), 75, 12, dt);
      if (p.spin.on && T - p.spin.t0 > SPIN_WIND + SPIN_DRIVE) {
        const end = p.spin.dir * TAU;
        if (Math.abs(p.spinB.x - end) < .015 && Math.abs(p.spinB.v) < .15 && p.eyes.every(e => Math.abs(e.yaw.v) < .2)) {
          p.spin.on = false;
          p.spinB.x -= end;
          for (const e of p.eyes) e.yaw.x -= end;
        }
      }

      // eyes follow the face with their own springs: lag on the way, overshoot and settle on stop
      const faceYaw = p.lookX.x * .5 + p.spinB.x;
      p.eyes.forEach((e, i) => {
        const c = EYE[i];
        const ek = crisp ? Math.max(c.k * 8, 9000) : c.k;               // stiffer while reading: no blur, only a hint of overlap
        spring(e.yaw, faceYaw, ek, crisp ? 1.4 * Math.sqrt(ek) : c.d, dt);
        e.dy.v += -(liftAcc + p.hopAcc) * c.g * dt;              // body accelerates up -> eyes sink, and the other way round
        spring(e.dy, 0, c.kd, c.dd, dt);
      });

      if (ch.update) ch.update(p, dt);
    }

    // ---------- mood input (called by the simulator / firmware glue) ----------
    p.setMood = mood => Object.assign(p.mood, mood);
    p.trigger = ev => {
      if (ev.type === 'selfLook') { if (!p.selfLook && p.mood.power === 'on') startSelfLook(p.T); }
      else if (ev.type === 'waitNod') waitPulse(.6);           // one more agent waits
      else if (ev.type === 'waitNudge') { waitPulse(1); startBlink('double'); }   // still waiting: a reminder
      else if (ev.type === 'celebrate') p.celebrateQueued = 1;
      else if (ev.type === 'userBack') { if (p.mood.power === 'on' && !p.cel) startGreet(p.T); }
      else if (ev.type === 'peek' || ev.type === 'hop') p.waitQueued = { type: ev.type, until: p.T + 12 };   // plays as soon as the waiting ring has settled
      else if (ev.type === 'power' && ev.to === 'on' && ev.from !== 'on') {
        p.squash.v += 2.6; p.blinks = []; startBlink('double');                // waking up: stretch and blink
      }
    };

    // ---------- effects: sleep bubbles ----------
    function updateFx(dt, heat, sleepK) {
      if (sleepK > .7 && p.T > p.nextZ) {
        p.fx.push({ kind: 'z', x: p.x + R * .55, y: p.y - R * .75, t: 0, life: 3.2, r: rand(4, 7), ph: rand(0, TAU) });
        p.nextZ = p.T + rand(1.1, 1.8);
      }
      for (const f of p.fx) {
        f.t += dt;
        if (f.kind === 'z') { f.y -= 22 * dt; f.x += Math.sin(p.T * 1.7 + f.ph) * 8 * dt; }
      }
      p.fx = p.fx.filter(f => f.t < f.life);
    }
    function drawFx(cx, cy, rx, ry, kind) {
      for (const f of p.fx) {
        if (f.kind !== kind) continue;
        if (kind === 'z') {
          const a = Math.sin(Math.PI * f.t / f.life) * .5;
          ctx.strokeStyle = `rgba(200,212,255,${a})`; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(f.x, f.y, f.r * (1 + f.t * .25), 0, TAU); ctx.stroke();
        }
      }
    }
    // ---------- thinking rings: three broken, multicoloured orbits made of light ----------
    // Each ring has its own orientation, driven by springs: node (angle on screen), incl (tilt towards the
    // viewer; < 90° = lower half in front, > 90° = upper half in front) and yaw (turn around the vertical).
    // Now and then a ring turns, holds, swings over to the other vertical side (with a small overshoot),
    // holds again... The three rings do it out of sync; a shared slow precession and small "sympathetic"
    // nudges make them read as one process.
    const RINGS = [
      { rad: 1.24, flow: 1.8, h0: 185, h1: 265, ph: 0 },      // flow: default spin speed of the light along the ring
      { rad: 1.33, flow: -1.5, h0: 320, h1: 400, ph: 2.1 },
      { rad: 1.41, flow: 2.1, h0: 205, h1: 325, ph: 4.2 },
    ];
    const angDiff = (a, b) => ((a - b + Math.PI) % TAU + TAU) % TAU - Math.PI;
    [-.95, .25, 1.35].forEach((base, i) => {          // spread out, but not evenly
      const rg = RINGS[i];
      rg.node = S(base + rand(-.3, .3)); rg.incl = S(Math.random() < .5 ? rand(1.05, 1.3) : rand(1.84, 2.1)); rg.yaw = S(rand(-.6, .6));
      rg.tNode = rg.node.x; rg.tIncl = rg.incl.x; rg.tYaw = rg.yaw.x; rg.next = rand(.8, 3.8);
      rg.spd = S(rg.flow); rg.tSpd = rg.flow; rg.kSpd = 3; rg.phase = rand(0, TAU);
      rg.glow = S(0); rg.tGlow = 0; rg.seq = []; rg.nextSpd = rand(3, 12);
    });
    function updateRings(dt) {
      const T = p.T;
      for (const rg of RINGS) {
        if (T > rg.next && !p.cel && !p.wr) {
          const r = Math.random(), dir = Math.random() < .5 ? -1 : 1;
          if (r < .42) { rg.tNode += dir * rand(.45, 1.05); rg.tYaw += rand(-.45, .45); }           // turn
          else if (r < .8) rg.tIncl = rg.tIncl > Math.PI / 2 ? rand(1.02, 1.3) : rand(1.84, 2.12);  // swing to the other side
          else rg.tYaw += dir * rand(.6, 1.1);                                                    // roll around the vertical
          for (const o of RINGS) if (o !== rg && Math.abs(angDiff(o.tNode, rg.tNode)) < .3) rg.tNode += dir * .45;  // no twins
          for (const o of RINGS) if (o !== rg) { o.node.v += dir * rand(.04, .1); o.incl.v += rand(-.06, .06); }    // one process
          rg.next = T + rand(2.6, 5.5);
        }
        spring(rg.node, rg.tNode, 7, 3.8, dt);
        spring(rg.incl, rg.tIncl, 9, 3.0, dt);       // underdamped: a small overshoot when the swing stops
        spring(rg.yaw, rg.tYaw, 6, 3.3, dt);

        // spin: now and then a short burst (faster + uneven glow), or slow down, stop and turn the other way
        if (T > rg.nextSpd && !rg.seq.length && !p.cel && !p.wr) {
          const dir = Math.sign(rg.tSpd) || 1, base = Math.abs(rg.flow);
          if (Math.random() < .55) {
            const dur = rand(1, 2.2);
            rg.seq.push({ at: T, spd: dir * base * rand(2.8, 3.6), glow: 1, k: 6 }, { at: T + dur, spd: dir * base, glow: 0, k: 3 });
          } else {
            rg.seq.push({ at: T, spd: 0, glow: 0, k: 2.2 }, { at: T + rand(1.4, 2.2), spd: -dir * base, glow: 0, k: 2.5 });
          }
          rg.nextSpd = T + rand(7, 15);
        }
        while (rg.seq.length && rg.seq[0].at <= T) { const e = rg.seq.shift(); rg.tSpd = e.spd; rg.tGlow = e.glow; rg.kSpd = e.k; }
        spring(rg.spd, rg.tSpd, rg.kSpd, 2 * Math.sqrt(rg.kSpd) * .9, dt);
        spring(rg.glow, rg.tGlow, 5, 4, dt);
        rg.phase += rg.spd.x * p.ringSlow.x * dt;
      }
    }
    function ringPoint(rg, a) { return rg.wo ? waitPoint(rg.wo, a) : ringPointStd(rg, a); }
    function ringPointStd(rg, a) {                    // point of a ring in units of its radius; z > 0 = in front
      const t = p.T;
      const node = rg.node.x + t * .045, incl = rg.incl.x, yaw = rg.yaw.x + .2 * Math.sin(t * .11);   // + shared precession
      const x = Math.cos(a), y0 = Math.sin(a);
      const y = y0 * Math.cos(incl), z = y0 * Math.sin(incl);
      const xr = x * Math.cos(yaw) + z * Math.sin(yaw), zr = -x * Math.sin(yaw) + z * Math.cos(yaw);
      return { x: xr * Math.cos(node) - y * Math.sin(node), y: xr * Math.sin(node) + y * Math.cos(node), z: zr };
    }
    function ringHue(rg, a) {
      const h = rg.h0 + (rg.h1 - rg.h0) * (.5 + .5 * Math.sin(a + p.T * .4 + rg.ph));
      return rg.wYel ? h + (WAIT.hue - h) * rg.wYel : h;   // waiting: warm up through magenta and red to amber
    }
    const RING_N = 110;
    function drawRings(cx, cy, front) {
      const vis = ringVis();
      if (vis < .02) return;
      const t = p.T, pts = [[], [], []], br = p.cel ? clamp(p.cel.bright.x, 0, 1.2) : 0;
      ctx.save(); ctx.lineCap = 'round';
      RINGS.forEach((rg, r) => {
        const cr = p.cel && p.cel.rings[r];
        if (cr && cr.state === 'in') return;         // all of its light is inside the ball now
        if (p.wr && !rg.wAlive) return;              // merged into another ring
        const wt = p.wr ? rg.wThick : 1, wb = p.wr ? rg.wBright * (1 + .9 * rg.wFlash) : 1;   // waiting ring: thicker, brighter
        const fl = p.wr ? clamp(rg.wFlash, 0, 1.2) : 0;   // a flash: the whole ring lights up, gaps fill in, a halo
        const rad = R * (p.wr ? rg.wRad : rg.rad) * (.78 + .22 * vis);   // rings grow out of / shrink into the head
        let prev = ringPoint(rg, 0);
        for (let k = 0; k < RING_N; k++) {
          const a1 = (k + 1) / RING_N * TAU, am = (k + .5) / RING_N * TAU;
          const q = ringPoint(rg, a1);
          const zm = (prev.z + q.z) / 2;
          if ((zm >= 0) === front) {
            const fa = am - rg.phase, tp = p.patT;       // the gap pattern travels along the ring
            const d = Math.sin(3 * fa + rg.ph) + .6 * Math.sin(7 * fa - tp * .9 + rg.ph * 2) + .35 * Math.sin(13 * fa + tp * 1.7);
            // celebration: the part of the ring that has already left the orbit is drawn by drawStreams
            const gone = cr && cr.state === 'peel' && ((cr.dir * (cr.mHead - fa)) % TAU + TAU) % TAU <= cr.D;
            if (d > -.75 - .7 * fl && !gone) {                      // ~80 % of the ring is drawn, the rest are gaps
              const hue = ringHue(rg, am), depth = .55 + .45 * zm;
              // during a burst the ring glows unevenly: bright patches running along it, flickering
              const un = clamp(rg.glow.x, 0, 1) * clamp((.5 + .5 * Math.sin(5 * am - t * 6 + rg.ph * 3)) * (.65 + .35 * Math.sin(t * 13 + am * 11)), 0, 1);
              const al = vis * depth * (1 + 1.3 * un) * (1 + .6 * br) * wb;
              const x0 = cx + prev.x * rad, y0 = cy + prev.y * rad, x1 = cx + q.x * rad, y1 = cy + q.y * rad;
              if (fl > .02) {                             // flash halo
                ctx.strokeStyle = `hsla(${hue},100%,72%,${.3 * fl * vis * depth})`; ctx.lineWidth = 22 * depth * fl * wt;
                ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
              }
              if (d > -.25 - .7 * fl) {                   // a solid stretch of line, with a soft glow
                ctx.strokeStyle = `hsla(${hue},95%,${66 + 14 * un + 6 * br}%,${.16 * al * (1 + 1.5 * un)})`; ctx.lineWidth = 9 * depth * (1 + .8 * un) * (1 + .45 * br) * wt;
                ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
                ctx.strokeStyle = `hsla(${hue},100%,${Math.min(96, 70 + 18 * un + 24 * fl)}%,${Math.min(1, .92 * al)})`; ctx.lineWidth = 3.3 * depth * (1 + .35 * un) * (1 + .6 * fl) * wt;
                ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
              } else {                                    // ... that breaks up into particles
                const sz = Math.max(.8, 1.1 + 3.4 * (d + .75 + .7 * fl) * 2 / (1 + .7 * fl)) * depth * wt;   // (the flash fills the gaps)
                ctx.fillStyle = `hsla(${hue},100%,74%,${.85 * al})`;
                ctx.beginPath(); ctx.arc((x0 + x1) / 2, (y0 + y1) / 2, sz, 0, TAU); ctx.fill();
              }
              if (front) pts[r].push({ x: (x0 + x1) / 2, y: (y0 + y1) / 2, hue, al });
            }
          }
          prev = q;
        }
      });
      if (front) crossings(pts, t);
      ctx.restore();
    }
    // where two rings cross in front, their light gathers into a small spark that blends both colours
    function crossings(pts, t) {
      for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
        let found = 0;
        for (let a = 0; a < pts[i].length && found < 3; a++) {
          const A = pts[i][a];
          for (const B of pts[j]) {
            if (Math.abs(A.x - B.x) < 6 && Math.abs(A.y - B.y) < 6) {
              const al = Math.min(A.al, B.al) * (.75 + .25 * Math.sin(t * 5 + a));
              const hue = (A.hue + B.hue) / 2, x = (A.x + B.x) / 2, y = (A.y + B.y) / 2;
              softEllipse(x, y, 16, 16, 0, [[0, `hsla(${hue},100%,85%,${.75 * al})`], [.35, `hsla(${hue},100%,72%,${.3 * al})`], [1, `hsla(${hue},100%,72%,0)`]]);
              softEllipse(x, y, 4, 4, 0, [[0, `rgba(255,255,255,${.9 * al})`], [1, 'rgba(255,255,255,0)']]);
              found++; a += 6;                          // one spark per crossing, not a row of them
              break;
            }
          }
        }
      }
    }
    // ---------- reading HUD: a quarter of an orbit of green binary, floating in the air below the face ----------
    // The orbit circles the head low (seen a little from above): its front passes under the face, its sides rise.
    // Only a quarter is used — from the front centre to the side he is reading on — with crisp cut ends.
    // Two rows of 0/1 hang right in the air (no panel), flip actively and flow from the pet's left to its right
    // (screen right to left). Pondering: the stream runs off past the far end and is gone. Reading again: it
    // bursts in from the other end and slows down to the reading pace. Changing sides: out, then in on the other side.
    const HUD = { ra: 1.5, yc: .24, b: .44, span: 80 * Math.PI / 180, space: .045 };   // in R; span = visible arc
    const hud = { chars: [], v: S(.2), active: false, side: 1 };
    function hudSpawn(s) {
      for (const row of [-1, 1]) hud.chars.push({ s: s + rand(-.006, .006), row, ch: Math.random() < .5 ? '0' : '1', tw: rand(0, TAU) });
    }
    function updateHud(dt) {
      const burst = p.T < p.burstUntil;
      let active = p.concK.x > .5 && p.readPhase !== 'ponder' && !p.selfLook;
      if (p.thinkSide !== hud.side) { if (!hud.chars.length) hud.side = p.thinkSide; else active = false; }   // out, then switch
      if (active && !hud.active) {                    // bursts in from the entry end and slows down
        for (let s = -.05; s > -2.2; s -= HUD.space) hudSpawn(s);
        hud.v.x = 2.2;
      }
      hud.active = active;
      spring(hud.v, active ? (burst ? .5 : .2) : 1.9, active ? 6 : 10, active ? 4.6 : 5, dt);
      for (const c of hud.chars) c.s += hud.v.x * dt;
      if (active) {                                   // keep the strip full while reading
        let minS = 9; for (const c of hud.chars) if (c.s < minS) minS = c.s;
        for (let s = minS - HUD.space; s > -.06; s -= HUD.space) hudSpawn(s);
      }
      hud.chars = hud.chars.filter(c => c.s < 1.06);
      const flip = (burst ? 16 : 7) * dt * .5;        // actively flipping digits
      for (const c of hud.chars) if (Math.random() < flip) c.ch = c.ch === '0' ? '1' : '0';
    }
    // The strip is a real 3D ribbon: a band on a tilted circular orbit around the head. Every glyph is glued flat
    // onto that band with its face turned inward, to the pet (the pet reads it, not us). So nothing is a billboard:
    // each glyph is drawn through the affine map of its own little patch of the band (orthographic projection),
    // and the look follows from the geometry — in front of the pet we see the glyphs from behind (mirrored),
    // towards the side they turn edge-on and get narrow, tilted along the band.
    function drawHud(cx, cy) {
      if (!hud.chars.length) return;
      const ra = R * HUD.ra, yc = R * HUD.yc;
      const sa = HUD.b / HUD.ra, ca = Math.sqrt(1 - sa * sa);   // orbit tilt: seen a little from above
      const P = a => ({ x: ra * Math.sin(a), y: yc + ra * Math.cos(a) * sa, z: ra * Math.cos(a) * ca });   // on the orbit
      const Tg = a => ({ x: Math.cos(a), y: -Math.sin(a) * sa, z: -Math.sin(a) * ca });                  // along it
      const N = { x: 0, y: -ca, z: sa };              // across the band ("up" of the ribbon)
      // s = 0 at the entry end, 1 at the exit end; the angle runs from the pet's left to its right
      const th0 = hud.side < 0 ? 5 * Math.PI / 180 : 75 * Math.PI / 180;
      const th = s => th0 - HUD.span * s;
      const half = R * .1;                            // half-width of the band
      ctx.save();
      // crisp ends: clip to the band itself, so both ends are cut straight across the ribbon
      ctx.beginPath();
      const K = 24;
      for (let k = 0; k <= K; k++) { const q = P(th(k / K)); ctx.lineTo(cx + q.x + N.x * half, cy + q.y + N.y * half); }
      for (let k = K; k >= 0; k--) { const q = P(th(k / K)); ctx.lineTo(cx + q.x - N.x * half, cy + q.y - N.y * half); }
      ctx.closePath(); ctx.clip();
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `700 ${Math.round(R * .078)}px ui-monospace, Consolas, monospace`;
      for (const c of hud.chars) {
        if (c.s < -.04 || c.s > 1.04) continue;
        const a = th(c.s), q = P(a), T = Tg(a);
        const off = c.row * R * .05;                  // two rows across the band
        const x = cx + q.x + N.x * off, y = cy + q.y + N.y * off;
        const k = 1 + .1 * (q.z / ra);                // a touch of perspective: nearer = slightly bigger
        const tw = .5 + .5 * Math.sin(p.T * 7 + c.tw);
        const overBody = q.z > 0 && ((x - cx) / (R * 1.02)) ** 2 + ((y - cy) / (R * 1.02)) ** 2 < 1;
        ctx.save();
        // glyph axes on the band, facing inward: reading direction = -tangent (the pet's left -> right),
        // glyph "down" = -band up. Projected to the screen this is a plain 2D affine map.
        ctx.translate(x, y);
        ctx.transform(-T.x * k, -T.y * k, -N.x * k, -N.y * k, 0, 0);
        if (overBody) {                               // darker green over the white body, bright green in the air
          ctx.shadowColor = 'rgba(40,200,110,.55)'; ctx.shadowBlur = 5;
          ctx.fillStyle = `hsla(146,90%,${30 + 10 * tw}%,.9)`;
        } else {
          ctx.shadowColor = 'rgba(70,255,140,.9)'; ctx.shadowBlur = 8;
          ctx.fillStyle = `hsla(${136 + 12 * tw},95%,${56 + 22 * tw}%,${.7 + .3 * tw})`;
        }
        ctx.fillText(c.ch, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }

    // particles leave the front of a ring and sink into the head
    function spawnAbsorb() {
      const n = RINGS.length;
      for (let tries = 0; tries < 5; tries++) {
        const r = Math.floor(Math.random() * n), rg = RINGS[r], a = rand(0, TAU), q = ringPoint(rg, a);
        if (q.z < .2) continue;
        const sx = q.x * rg.rad, sy = q.y * rg.rad, len = Math.hypot(sx, sy) || 1;
        const k = Math.min(.9, len * .55) / len;
        p.absorb.push({ sx, sy, tx: sx * k, ty: sy * k, hue: ringHue(rg, a), t: 0, life: rand(.6, .9), bend: rand(-.15, .15) });
        break;
      }
      p.nextAbsorb = p.T + rand(.12, .3) / (1 + RINGS.reduce((s, rg) => s + rg.glow.x, 0));   // bursts feed the head more
    }
    function updateAbsorb(dt) {
      for (const f of p.absorb) {
        f.t += dt;
        if (f.t >= f.life && !f.done) { f.done = true; p.flashes.push({ x: f.tx, y: f.ty, hue: f.hue, t: 0 }); }
      }
      p.absorb = p.absorb.filter(f => !f.done);
      for (const f of p.flashes) f.t += dt;
      p.flashes = p.flashes.filter(f => f.t < .4);
    }
    function drawAbsorb(cx, cy) {
      for (const f of p.absorb) {
        const k = easeIn(clamp(f.t / f.life, 0, 1)), b = Math.sin(Math.PI * k) * f.bend;
        const x = f.sx + (f.tx - f.sx) * k - (f.ty - f.sy) * b, y = f.sy + (f.ty - f.sy) * k + (f.tx - f.sx) * b;
        const s = 3.4 * (1 - .55 * k);
        softEllipse(cx + x * R, cy + y * R, s * 2.6, s * 2.6, 0, [[0, `hsla(${f.hue},100%,80%,${.95 * (1 - .3 * k)})`], [.35, `hsla(${f.hue},100%,70%,${.4 * (1 - .3 * k)})`], [1, `hsla(${f.hue},100%,70%,0)`]]);
      }
      for (const f of p.flashes) {                    // a soft spark where a particle sank in
        const a = 1 - f.t / .4;
        softEllipse(cx + f.x * R, cy + f.y * R, R * .14, R * .14, 0, [[0, `hsla(${f.hue},100%,75%,${.32 * a})`], [1, `hsla(${f.hue},100%,75%,0)`]]);
      }
    }

    // ---------- waiting: the rings stop and merge into one calm amber ring ----------
    // The light on the rings stops at once. Then every ring starts turning around the vertical axis (each at
    // its own speed, some the other way), they settle to the same tilt and size, and as soon as two of them
    // meet they become one (a short flash) -- the rings never break or fly off. The last one grows a little
    // bigger and thicker and glows amber, brighter than the thinking rings, still broken into stretches and
    // particles. Then it floats: it lazily tips over to one side, hangs there, tips over to the other side;
    // along itself it only drifts a little one way and back.
    // A ring's orientation here is its normal: phi = tilt from the vertical, th = turn around the vertical.
    const WAIT = {
      hue: 408,        // amber (48 deg), reached going up through magenta and red
      stop: .12,       // s: the light stops, then the turning starts
      settle: .42,     // s to the common tilt / size
      t1: .62, t2: 1.0,   // s after the start of the turning: the two meetings
      w: 3.4,          // rad/s, turning speed of the ring the others catch up with (they are faster)
      ramp: .2,        // s to speed the turning up
      phiM: .75,       // tilt while merging: the turning is clearly visible
      phi: .2,         // tilt of the final ring (0 = lying flat), it rocks around this
      view: .5,        // we look at the waiting ring a little from above: it never turns edge-on over the eyes
      rad: 1.33, radF: 1.46,   // size while merging / of the final ring (in R)
      tilt: .34,       // how far the final ring tips to each side (sine of the tilt)
      lean: .08,       // ... and a little towards us all the time (so it never passes the upright through zero)
      kTilt: 2.2, dTilt: 2.5,   // soft, lazy tipping with a hint of overshoot
      coast: 2,        // s: after the merge the ring makes one full turn of its tilt (fast, easing out), then stops
      coastPhi: .4,    // its tilt while it turns
      sparks: 20,      // twinkling sparks around the waiting ring
    };
    function waitPoint(wo, a) {
      const sp = Math.sin(wo.phi), cp = Math.cos(wo.phi), st = Math.sin(wo.th), ct = Math.cos(wo.th);
      const nx = sp * st, ny = -cp, nz = sp * ct;     // normal
      const hx = ct, hz = -st;                        // horizontal, across the normal
      const ex = ny * hz, ey = nz * hx - nx * hz, ez = -ny * hx;   // normal x h
      const b = wo.a0 + wo.s * a, cb = Math.cos(b), sb = Math.sin(b);
      const x = cb * hx + sb * ex, y = sb * ey, z = cb * hz + sb * ez;
      return { x, y: y * VC - z * VS, z: y * VS + z * VC };   // seen a little from above
    }
    const VC = Math.cos(WAIT.view), VS = -Math.sin(WAIT.view);   // the vertical axis leans towards us: seen from above
    // the ring's current orientation (from its springs) as phi / th, keeping where its light pattern sits
    function waitOrient(rg) {
      const u = ringPointStd(rg, 0), v = ringPointStd(rg, Math.PI / 2);
      let nx = u.y * v.z - u.z * v.y, ny = u.z * v.x - u.x * v.z, nz = u.x * v.y - u.y * v.x, sg = 1;
      [ny, nz] = [ny * VC + nz * VS, -ny * VS + nz * VC];      // into the frame of the tilted view
      if (ny > 0) { nx = -nx; ny = -ny; nz = -nz; sg = -1; }   // the normal that points up
      const phi = Math.acos(clamp(-ny, -1, 1)), th = Math.atan2(nx, nz);
      const wo = { phi, th, a0: 0, s: sg, phi0: phi, th0: th, w: 0 };
      const h = waitPoint(wo, 0), e = waitPoint(Object.assign({}, wo, { a0: Math.PI / 2 }), 0);
      wo.a0 = Math.atan2(u.x * e.x + u.y * e.y + u.z * e.z, u.x * h.x + u.y * h.y + u.z * h.z);
      return wo;
    }
    function startWait() {
      const T = p.T, shown = ringVis() > .3;
      for (const rg of RINGS) {
        rg.seq = []; rg.tSpd = 0; rg.kSpd = 160; rg.tGlow = 0;  // the light stops at once
        rg.wo = waitOrient(rg); rg.wAlive = shown; rg.wRad = rg.rad; rg.wThick = 1; rg.wBright = 1; rg.wFlash = 0; rg.wYel = 0;
      }
      // All rings turn the same way (picked at random each time). The one furthest ahead in that direction is
      // the slowest and the others catch up with it, each at the speed that brings it there exactly on time:
      // the nearer one at t1, the further one at t2. Nobody turns back, nobody stalls.
      const dir = Math.random() < .5 ? -1 : 1, g = tau => tau < WAIT.ramp ? tau * tau / (2 * WAIT.ramp) : tau - WAIT.ramp / 2;
      const behind = (i, j) => ((dir * (RINGS[j].wo.th0 - RINGS[i].wo.th0)) % TAU + TAU) % TAU;   // how far i is behind j
      let best = null;
      for (const A of [0, 1, 2]) {                    // the leader that keeps the others' catching up shortest
        const o = [0, 1, 2].filter(i => i !== A).sort((i, j) => behind(i, A) - behind(j, A));
        const cost = Math.max(behind(o[0], A) / g(WAIT.t1), behind(o[1], A) / g(WAIT.t2));
        if (!best || cost < best.cost) best = { A, B: o[0], C: o[1], cost };
      }
      p.wr = { t0: T, phase: shown ? 'merge' : 'hold', vis: S(ringVis()), A: best.A, B: best.B, C: best.C, merged: 0, dir, step: 0 };
      const a = RINGS[best.A];
      a.wAlive = true;
      if (!shown) {                                    // nothing to merge: the amber ring grows out of the head
        Object.assign(a.wo, { phi: WAIT.phi, th: rand(-3, 3), phi0: WAIT.phi });
        a.wRad = WAIT.radF; a.wThick = 1.35; a.wBright = 1.3; a.wYel = 1; a.wo.w = 0;
        return;
      }
      a.wo.w = dir * WAIT.w;
      RINGS[best.B].wo.w = a.wo.w + dir * behind(best.B, best.A) / g(WAIT.t1);
      RINGS[best.C].wo.w = a.wo.w + dir * behind(best.C, best.A) / g(WAIT.t2);
    }
    function waitPulse(k) { if (p.wr) RINGS[p.wr.A].wFlash = Math.max(RINGS[p.wr.A].wFlash, k); }
    function updateWait(dt) {
      const w = p.wr, T = p.T, A = RINGS[w.A];
      spring(w.vis, w.phase === 'out' ? 0 : 1, 30, 11, dt);
      if (w.phase === 'out' && w.vis.x < .02) { endWait(); return; }
      for (const rg of RINGS) rg.wFlash *= Math.exp(-4 * dt);
      if (w.phase === 'merge') {
        const tau = Math.max(0, T - w.t0 - WAIT.stop);
        const g = tau < WAIT.ramp ? tau * tau / (2 * WAIT.ramp) : tau - WAIT.ramp / 2;
        const k = easeInOut(clamp(tau / WAIT.settle, 0, 1));
        for (const rg of RINGS) {
          if (!rg.wAlive) continue;
          rg.wo.phi = rg.wo.phi0 + (WAIT.phiM - rg.wo.phi0) * k;
          rg.wo.th = rg.wo.th0 + rg.wo.w * g;
          rg.wRad = rg.rad + (WAIT.rad - rg.rad) * k;
          rg.wYel = .55 * clamp((T - w.t0) / 1.1, 0, 1);
        }
        if (w.merged === 0 && tau >= WAIT.t1) { RINGS[w.B].wAlive = false; A.wFlash = 1; w.merged = 1; }
        if (w.merged === 1 && tau >= WAIT.t2) {
          RINGS[w.C].wAlive = false; A.wFlash = 1; w.merged = 2;
          w.phase = 'coast'; w.coastT = T; w.coastTh = A.wo.th;   // pushed on by the merge: one turn, then it stops
        }
        return;
      }
      // The one ring floats lazily. Its tilt (here: where its normal leans, tx = left / right, tz = towards us)
      // tips over to one side, hangs there for a few seconds drifting a little, then tips over to the other
      // side, and so on. Along itself it hardly moves: only a lazy drift a bit one way and back.
      const wo = A.wo;
      updateSparks(dt);
      if (w.phase === 'coast') {
        // inertia: the merged ring goes on turning its tilt the way the merge pushed it, slowing down softly;
        // along itself it gradually stops turning with it (the light pattern settles where it is)
        // a full turn of its tilt the way the merge pushed it, fast at first, easing out to a stop
        const k = clamp((T - w.coastT) / WAIT.coast, 0, 1), kc = clamp((T - w.coastT) / .8, 0, 1);
        const th = w.coastTh + w.dir * TAU * (1 - (1 - k) * (1 - k)), dth = th - wo.th;
        wo.th = th; wo.a0 += dth * kc;
        wo.phi += (WAIT.coastPhi - wo.phi) * Math.min(1, 1.2 * dt);
        A.wRad += (WAIT.radF - A.wRad) * Math.min(1, 4 * dt);
        A.wThick += (1.35 - A.wThick) * Math.min(1, 4 * dt);
        A.wBright += (1.3 - A.wBright) * Math.min(1, 4 * dt);
        A.wYel += (1 - A.wYel) * Math.min(1, 3 * dt);
        if (k >= 1) { w.phase = 'hold'; wo.w = 0; }
        return;
      }
      if (!A.wTilt) {                                   // start from where the merge left it, keeping its speed
        const sp = Math.sin(wo.phi), w = wo.w || 0;
        A.wTilt = { x: S(sp * Math.sin(wo.th)), z: S(sp * Math.cos(wo.th)) };
        A.wTilt.x.v = sp * w * Math.cos(wo.th); A.wTilt.z.v = -sp * w * Math.sin(wo.th);
        // it stays where the merge threw it (only kept from leaning far away from us) and hangs there for a
        // while; the lazy tipping from side to side starts later
        A.wHome = { x: A.wTilt.x.x, z: Math.max(A.wTilt.z.x, -.02) };
        A.wSide = 0; A.wNext = T + rand(2.5, 4); A.wHoldT = T;
        wo.base = wo.a0 - wo.th;                        // the light pattern stays where it is on the ring
      }
      if (T > A.wNext) {                                // tip over to the (other) side
        A.wSide = A.wSide ? -A.wSide : (A.wTilt.x.x >= 0 ? -1 : 1); A.wNext = T + rand(3, 5);
      }
      const amp = clamp((T - A.wHoldT) / 2, 0, 1);     // the small drifts fade in, nothing jumps
      const tx = (A.wSide ? A.wSide * WAIT.tilt : A.wHome.x) + .03 * amp * Math.sin(T * .7);
      const tz = (A.wSide ? WAIT.lean : A.wHome.z) + .03 * amp * Math.sin(T * .53 + 1);
      const kt = A.wSide ? WAIT.kTilt : .9, dtl = A.wSide ? WAIT.dTilt : 1.9;   // softer while it just hangs
      spring(A.wTilt.x, tx, kt, dtl, dt);
      spring(A.wTilt.z, tz, kt, dtl, dt);
      const lx = A.wTilt.x.x, lz = A.wTilt.z.x;
      wo.phi = Math.asin(clamp(Math.hypot(lx, lz), 0, .95));
      wo.th = Math.atan2(lx, lz);
      wo.a0 = wo.base + wo.th + amp * (.12 * Math.sin(T * .37) + .05 * Math.sin(T * .91 + 2));   // lazy drift along itself
      A.wRad += (WAIT.radF - A.wRad) * Math.min(1, 4 * dt);
      A.wThick += (1.35 - A.wThick) * Math.min(1, 4 * dt);
      A.wBright += (1.3 - A.wBright) * Math.min(1, 4 * dt);
      A.wYel += (1 - A.wYel) * Math.min(1, 3 * dt);
    }
    // twinkling sparks around the waiting ring: they sit near it (tilting with it), drift a little, flare up and
    // fade at random, so the eye keeps being drawn to it -- small and soft, no glare
    function updateSparks(dt) {
      const w = p.wr;
      if (!w.sparks) w.sparks = [];
      for (const k of w.sparks) { k.t += dt; k.a += k.da * dt; }
      w.sparks = w.sparks.filter(k => k.t < k.life);
      while (w.phase !== 'merge' && w.phase !== 'out' && w.sparks.length < WAIT.sparks) {
        w.sparks.push({ a: rand(0, TAU), da: rand(-.12, .12), dr: rand(-.14, .14), dy: rand(-.16, .16), t: 0,
                        life: rand(.9, 2.2), tw: rand(5, 11), ph: rand(0, TAU), size: rand(1.6, 3), star: Math.random() < .4 });
        if (w.sparks.length > 4 && Math.random() < .5) break;   // spread their births out
      }
    }
    function drawWaitSparks(cx, cy, front) {
      const w = p.wr;
      if (!w || !w.sparks) return;
      const A = RINGS[w.A], vis = clamp(w.vis.x, 0, 1), rad = R * A.wRad * (.78 + .22 * vis);
      for (const k of w.sparks) {
        const q = ringPoint(A, k.a);
        if ((q.z >= 0) !== front) continue;
        const x = cx + q.x * rad * (1 + k.dr), y = cy + q.y * rad * (1 + k.dr) + k.dy * R;
        const life = Math.sin(Math.PI * k.t / k.life), tw = .55 + .45 * Math.sin(p.T * k.tw + k.ph);
        const a = Math.min(1, vis * life * tw * (.75 + .35 * q.z) * 1.3), r = k.size * (1 + .4 * tw);
        softEllipse(x, y, r * 4.5, r * 4.5, 0, [[0, `rgba(255,225,120,${.7 * a})`], [.4, `rgba(255,205,80,${.25 * a})`], [1, 'rgba(255,205,80,0)']]);
        softEllipse(x, y, r, r, 0, [[0, `rgba(255,250,225,${.95 * a})`], [1, 'rgba(255,240,190,0)']]);
        if (k.star && tw > .75) {                       // the brighter ones glint as a tiny cross
          const L = r * 5 * (tw - .75) * 4;
          ctx.strokeStyle = `rgba(255,240,190,${.75 * a})`; ctx.lineWidth = 1.1;
          ctx.beginPath(); ctx.moveTo(x - L, y); ctx.lineTo(x + L, y); ctx.moveTo(x, y - L); ctx.lineTo(x, y + L); ctx.stroke();
        }
      }
    }
    function endWait() {
      p.wr = null;
      p.thinkVis.x = 0; p.thinkVis.v = 0;              // still thinking? the rings grow out of the head again
      for (const rg of RINGS) {
        delete rg.wo; delete rg.wTilt;
        rg.wAlive = true; rg.wYel = 0;
        rg.tSpd = rg.flow; rg.spd.x = rg.flow; rg.spd.v = 0; rg.kSpd = 3; rg.nextSpd = p.T + rand(3, 10);
      }
    }

    // ---------- you are back: a happy hello ----------
    // Nobody touched the PC for a long time (brain.js: awayAfter) and he was waiting; the first input: he turns
    // right to you at once (the eyes get a touch taller: "oh!"), then at once ^^ eyes (the same as when an
    // agent is done) and one short hop in the air, sometimes two (floating: up, a little below his place, back).
    // Whatever he was doing (hops, the puzzled face, peering out of the camera) stops for it.
    const GREET = { look: .65 };   // s he looks at you, eyes wide, before the ^^
    function startGreet(T) {
      if (p.hop) { p.greetAfterHop = true; return; }   // the hops to catch your eye play out first
      if (p.peek && !p.peek.leaving) { const b = p.peek.steps.findIndex(st => st.back); p.peek.i = b; p.peek.t0 = T - p.peek.steps[b].at - 1e-6; p.peek.leaving = true; updatePeek(T); }
      p.peek = null; p.hop = null; p.hopY = p.hopS.x;
      if (p.puzzle) { p.puzzle = null; p.puzzleK.x = 0; p.puzzleK.v = 0; }
      const two = Math.random() < .35, hops = [{ at: GREET.look + .2, dur: .95, h: rand(46, 54), up: false, soft: true }];
      if (two) hops.push({ at: GREET.look + .2 + .78, dur: .85, h: rand(32, 40), up: false, soft: true });
      const last = hops[hops.length - 1];
      p.greet = { t0: T, hops, wide: 2, squeezed: false, out: last.at + last.dur * .8 + .25 };
      // a sharp turn to you -- eyes and head snap over (stiffer springs for a moment, see snapUntil) and he
      // perks up a little, so it is plain he noticed you even if he was already looking about your way
      p.gaze = { x: 0, y: -.02 }; p.micro = { x: 0, y: 0 }; p.nextGaze = T + 99; p.nextMicro = T + 3;
      p.snapUntil = T + .35; p.headY.v -= 2.2; p.squash.v += 1.6;
      p.blinks = [];
    }
    function updateGreet(T) {
      const g = p.greet, t = T - g.t0;
      if (t >= GREET.look && !g.squeezed) { g.squeezed = true; g.wide = 0; p.squash.v -= 1.3; }   // ^^ with a little squeeze
      if (t > g.out + CEL.antic && p.joy.x < .005) { p.joy.x = 0; p.joy.v = 0; p.greet = null; p.nextGaze = T + .6; p.nextMicro = T + .3; }
    }

    // ---------- waiting: it builds up in steps, then lets go ----------
    // [s of waiting, what]: at 15 s he hops at you to catch your eye (and, if you still don't answer, makes a
    // puzzled face); at 1, 3 and 7 min he flies up to the camera and looks out for you; after that he only waits
    // quietly (no more asking: a pet that keeps nagging for an hour gets annoying)
    const WAIT_STEPS = [[15, 'hop'], [60, 'peek'], [180, 'peek'], [420, 'peek']];

    // Hops: he looks right at you and bounces in the air, two quick runs of three and a last, higher one (~4 s).
    // There is no floor: every hop is a quick lift and a fall back past his place (he sinks a little lower, the
    // momentum), then he floats back up -- a spring follows the scripted hops, its overshoot is that sink.
    // Every take-off makes the whole ring flash (along itself it stays as still as before) and the ring's tilt
    // gets a small knock. Then, if you still don't answer: he looks around, lost (normal eyes, the head turns
    // a little), ~1.2 s, and only then the puzzled face; a blink brings the normal eyes back.
    function startHop(T) {
      const hops = [], add = (at, dur, h) => hops.push({ at, dur, h, up: false });
      add(.12, .4, rand(46, 54)); add(.58, .4, rand(40, 48)); add(1.04, .42, rand(48, 56));
      add(1.9, .4, rand(44, 52)); add(2.36, .4, rand(40, 48)); add(2.82, .42, rand(48, 56));
      add(3.44, .5, rand(62, 70));
      p.hop = { t0: T, hops, end: 3.94 + .35 };
      p.gaze = { x: 0, y: -.04 }; p.nextGaze = T + 99;
      p.puzzleSide = 1;                                // the right eye shrinks (as in the reference)
    }
    function hopTarget(T) {                            // the scripted lift: a quick hump per hop
      const h = p.hop || p.greet;
      if (!h) return 0;
      const t = T - h.t0;
      let y = 0;
      for (const o of h.hops) {                       // the latest hop that has started leads
        const u = (t - o.at) / o.dur;
        if (u <= 0 || u >= 1) continue;
        if (!o.soft) y = -o.h * Math.sin(Math.PI * u);
        else {                                        // floating hop: up fast, hang at the top, sink softly a bit
          const s = o.h * .09;                        // below his place, float back -- no landing
          y = u < .3 ? -o.h * (1 - (1 - u / .3) * (1 - u / .3))
            : u < .74 ? -o.h + (o.h + s) * easeInOut((u - .3) / .44)
            : s * (1 - easeInOut((u - .74) / .26));
        }
      }
      return y;
    }
    function updateHopMotion(T, dt) {
      const v0 = p.hopS.v;
      spring(p.hopS, hopTarget(T), 480, 17, dt);     // underdamped: falls a bit below his place, floats back
      p.hopAcc = dt > 0 ? (p.hopS.v - v0) / dt : 0;
      p.hopY = p.hopS.x;
    }
    function updateHop(T) {
      const h = p.hop, waiting = p.wr && p.wr.phase !== 'out' && !p.cel;
      if (h) {
        const t = T - h.t0, A = p.wr ? RINGS[p.wr.A] : null;
        if (!waiting) h.hops = h.hops.filter(o => t >= o.at);   // answered: finish the hop in the air, no more
        for (const o of h.hops) if (t >= o.at && !o.up) {
          o.up = true;
          if (A) { A.wFlash = 1; if (A.wTilt) { A.wTilt.z.v += rand(-.18, .18); A.wTilt.x.v += rand(-.18, .18); } }
        }
        const last = h.hops[h.hops.length - 1];
        if (!last || t > last.at + last.dur + .35) {
          p.hop = null;
          if (p.greetAfterHop) { p.greetAfterHop = false; startGreet(T); }   // you came back during the hops
          else if (waiting) {                          // still no answer: "they didn't see me?" -- a look around
            const s = Math.random() < .5 ? -1 : 1;
            p.puzzle = { t0: T, phase: 'look', on: false, looks: [[0, s * rand(.36, .46), rand(-.1, 0)], [.55, -s * rand(.36, .46), rand(-.08, .02)]], li: 0, huhAt: T + rand(1.15, 1.35) };
          } else p.nextGaze = T + .3;
        }
        return;
      }
      const z = p.puzzle;
      if (z.phase === 'look') {
        for (let l = z.looks[z.li]; l && T - z.t0 >= l[0]; l = z.looks[++z.li]) p.gaze = { x: l[1], y: l[2] };
        if (!waiting) { p.puzzle = null; p.nextGaze = T + .3; return; }
        if (T >= z.huhAt) { z.phase = 'huh'; z.on = true; z.blinkAt = T + rand(2.2, 2.8); p.gaze = { x: 0, y: 0 }; }
        return;
      }
      // "huh?": the eyes tilt towards each other, one gets a bit smaller; a blink brings the normal eyes back
      // (they change while the lids are closed)
      if (z.on && (T > z.blinkAt || !waiting)) { startBlink('quick', true); z.on = false; z.offAt = T + .08; }
      if (!z.on && T >= z.offAt) { p.puzzleK.x = 0; p.puzzleK.v = 0; p.puzzle = null; p.nextGaze = T + .4; }
    }

    // ---------- long wait: he flies up to the camera and looks out of it for you ----------
    // Nobody has answered for a long time: he fixes his eyes on you, gathers himself, flies right up to the glass
    // (the screen) with his ring, brakes softly and peers out, the way one looks out of a window: to one
    // side, the other, up past the edge, back to the middle (sometimes pressing even closer, eyes wide), a slow
    // blink -- nobody? -- and floats back. The head looks around with the eyes here (normally, while waiting, only
    // the eyes move). If the waiting ends meanwhile, he floats back at once.
    const PEEK = {
      z: .8,           // how much bigger he gets at the glass (+80%)
      zClose: .95,     // ... pressing even closer
      arc: 30,         // px: the dash is not a straight line, it sags a little (a shallow arc down)
    };
    function startPeek(T) {
      const s = Math.random() < .5 ? -1 : 1, closer = Math.random() < .6;
      const steps = [
        { at: 0, gaze: { x: 0, y: 0 }, blink: 'quick' },                              // a look at you...
        { at: .3, go: true },                                                         // ... a little back, then a dash to the glass
        { at: 1.3, gaze: { x: s * rand(.72, .88), y: rand(-.14, .04) } },             // looks out: one side
        { at: 2.2, gaze: { x: -s * rand(.72, .88), y: rand(-.08, .1) }, blink: Math.random() < .5 ? 'quick' : null },   // the other
        { at: 3.15, gaze: { x: s * rand(.3, .48), y: rand(-.6, -.45) } },            // up, past the edge
        { at: 3.9, gaze: { x: 0, y: rand(-.04, .04) }, tilt: s * .1, closer },        // the middle again
        { at: closer ? 5.35 : 4.8, blink: 'slow', tilt: 0, wide: 0 },                 // nobody?..
        { at: closer ? 5.85 : 5.3, back: true },                                      // a little forward, then a dash back
        { at: closer ? 7.1 : 6.55, end: true },
      ];
      p.peek = { t0: T, steps, i: 0, tilt: 0, wide: 0 };
      p.nextGaze = T + 99;
    }
    // A move to / from the glass, the way a quick little creature moves: a short wind-up the other way (ant, in
    // zoom; eased in and out), then a sharp dash that starts fast and brakes softly to a stop (no bump, no squish)
    function peekMove(T, to, ant, tA, tD, arc) {
      const from = p.peekZ.x;
      p.peekMove = { t0: T, from, to, back: from + ant, tA, tD, arc, y0: p.peekY };
    }
    function updatePeekMove(T) {
      const m = p.peekMove;
      if (!m) return;
      const t = T - m.t0;
      if (t < m.tA) p.peekZ.x = m.from + (m.back - m.from) * easeInOut(t / m.tA);
      else {
        const k = clamp((t - m.tA) / m.tD, 0, 1), e = 1 - Math.pow(1 - k, 4);   // fast off, long soft braking
        p.peekZ.x = m.back + (m.to - m.back) * e;
        // a shallow arc down along the way: it sinks in gently (no jolt at the start, sin^2), lowest about a third
        // of the way, and comes back up while it brakes
        const s = 1 - (1 - k) * (1 - k), b = Math.sin(Math.PI * s);
        p.peekY = m.y0 * (1 - s) + m.arc * b * b;
        if (k >= 1) { p.peekMove = null; p.peekY = 0; }
      }
    }
    function updatePeek(T) {
      const pk = p.peek;
      if ((!p.wr || p.wr.phase === 'out' || p.cel) && !pk.leaving) {   // the waiting is over: back at once
        const b = pk.steps.findIndex(st => st.back);
        if (pk.i <= b) { pk.i = b; pk.t0 = T - pk.steps[b].at - 1e-6; }
        pk.leaving = true;
      }
      for (let st = pk.steps[pk.i]; st && T - pk.t0 >= st.at; st = pk.steps[++pk.i]) {
        if (st.gaze) p.gaze = { x: st.gaze.x, y: st.gaze.y };
        if (st.blink) startBlink(st.blink, true);
        if (st.tilt !== undefined) pk.tilt = st.tilt;
        if (st.wide !== undefined) pk.wide = st.wide;
        if (st.go) peekMove(T, PEEK.z, -.07, .3, .55, PEEK.arc);
        if (st.closer) { peekMove(T, PEEK.zClose, -.03, .2, .5, PEEK.arc * .35); pk.wide = .8; }
        if (st.back) { peekMove(T, 0, .06, .24, .62, PEEK.arc); pk.wide = 0; pk.tilt = 0; p.gaze = { x: 0, y: .05 }; }
        if (st.end) {
          p.peek = null; p.nextGaze = T + .3;
          return;
        }
      }
    }

    // ---------- "done": the rings dive into the ball ----------
    // The rings speed up and flare. Then, out of sync, each one peels off its orbit at one point: the light leaves
    // along the orbit, makes a small hook and dives into the upper half of the ball, the rest of the ring following
    // like a train (gaps and particles of the ring make it read as a stream of "coins"). While light is pouring in,
    // the ball shudders as if hit from above (coins into a chest), the entry spot glows in the ring's colour, and
    // every ring leaves a swirl of its colour inside — together they shimmer. When all are in: a short squash with
    // ^^ eyes, a happy hop, ring particles with soft tails that circle the ball for a moment and fade, and a short
    // soft green glow.
    const CEL = {
      charge: .8,      // s of speeding up and flaring before the first ring peels off
      stagger: .3,     // s between the rings peeling off (plus a little randomness)
      spin: 4.2,       // rad/s of the light along the ring while charging (normal ~1.8)
      drain: 9,        // ... and while it pours out (it keeps accelerating towards this)
      kDrain: 2.6,
      accel: .5,       // how much the light speeds up along the hook
      settle: .12,     // s after the last light is in, before the squash
      squeeze: .26,    // s of the squash before the hop (the eyes bend into ^^ with it, not before)
      happy: 1.6,      // s the ^^ eyes stay after the hop
      antic: .18,      // s the arcs flatten before the eyes snap open
      parts: 30,       // ring particles at the hop
    };
    const LOOKS = ['one', 'none', 'two', 'none'];    // celebration n uses LOOKS[n % 4]
    let celN = 0;
    const ENTRY = [-2.2, -1.57, -.94];               // entry directions on the screen (upper half), one per ring
    const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    function ringVis() { return clamp(p.cel ? p.cel.vis.x : p.wr ? p.wr.vis.x : p.thinkVis.x, 0, 1); }

    function startCelebration() {
      const order = shuffle([0, 1, 2]), ent = shuffle(ENTRY.slice());
      p.cel = {
        t0: p.T, phase: 'dive', vis: S(ringVis()), bright: S(), happy: S(), eyeP: S(), watch: false, looks: [], hitAt: 0, squeezeAt: 0, jumpAt: 0, parts: [],
        rings: RINGS.map((rg, i) => {
          const th = ent[i] + rand(-.12, .12), r = rand(.64, .78);
          return { peelAt: CEL.charge + order.indexOf(i) * CEL.stagger + rand(-.05, .05), state: 'orbit',
                   dir: Math.sign(rg.tSpd || rg.flow) || 1, E: { x: Math.cos(th) * r, y: Math.sin(th) * r },
                   A: 0, mHead: 0, ph0: 0, D: 0, f: 0, path: null, eg: S(), fill: S(), inAt: 0, swirl: rand(0, TAU) };
        }),
      };
      RINGS.forEach((rg, i) => { rg.seq = []; rg.tSpd = p.cel.rings[i].dir * CEL.spin; rg.kSpd = 6; rg.tGlow = 1; });
      p.gaze = { x: rand(-.05, .05), y: -.1 }; p.nextGaze = p.T + 99;
      p.absorb = [];
      // every other celebration he calmly looks up while the light pours in (not following any ring: that would
      // twitch). The looks alternate: up to one side and stay there / up to one side, then over to the other.
      const mode = LOOKS[celN++ % LOOKS.length], sd = Math.random() < .5 ? -1 : 1;
      p.cel.watch = mode !== 'none';
      if (mode !== 'none') p.cel.looks.push({ at: CEL.charge, x: sd * rand(.36, .46), y: rand(-.6, -.5) });
      if (mode === 'two') p.cel.looks.push({ at: CEL.charge + rand(.9, 1.1), x: -sd * rand(.36, .46), y: rand(-.6, -.5), blink: true });
    }
    function endCel() {
      p.cel = null;
      p.thinkVis.x = 0; p.thinkVis.v = 0;            // still thinking? the rings grow out of the head again
      for (const rg of RINGS) {
        rg.tSpd = rg.flow; rg.spd.x = rg.flow; rg.spd.v = 0; rg.kSpd = 3;
        rg.tGlow = 0; rg.glow.x = 0; rg.glow.v = 0; rg.nextSpd = p.T + rand(3, 10);
      }
      p.nextGaze = p.T + rand(.2, .5); p.nextAction = p.T + rand(12, 20);
    }
    // where a ring peels off: on the front half, about a radian "before" its entry spot along the flow, so the
    // light runs on, swings out and hooks back in. Every candidate hook is tried: it must stay outside the ball's
    // silhouette (never across the face) until its last, straight approach to the entry spot.
    function pickPeel(cr, rg) {
      const th = Math.atan2(cr.E.y, cr.E.x);
      let best = 0, bestS = -1e9;
      for (let k = 0; k < 72; k++) {
        const a = k / 72 * TAU, q = ringPoint(rg, a), q2 = ringPoint(rg, a + cr.dir * .02);
        if (q.z < .1) continue;
        const tx = q2.x - q.x, ty = q2.y - q.y;
        if (Math.hypot(tx, ty) < .008) continue;     // here the light runs straight at the viewer
        const spin = Math.sign(q.x * ty - q.y * tx) || 1;
        const path = hookPath(rg, a, cr.dir, cr.E);
        let inside = 0;
        for (const pt of path.pts) {
          if (Math.hypot(pt.x, pt.y) < 1.02 && Math.abs(angDiff(Math.atan2(pt.y, pt.x), th)) > .3) inside++;
        }
        const sc = -3 * inside - Math.abs(angDiff(Math.atan2(q.y, q.x), th - spin * 1.1)) + .3 * q.z - .15 * path.L;
        if (sc > bestS) { bestS = sc; best = a; }
      }
      return best;
    }
    // the hook: a cubic curve from the peel point (along the orbit) to the entry spot (coming in from outside)
    function hookPath(rg, A, dir, E) {
      const q = ringPoint(rg, A), q2 = ringPoint(rg, A + dir * .02);
      const P0 = { x: q.x * rg.rad, y: q.y * rg.rad };
      let tx = q2.x - q.x, ty = q2.y - q.y; const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const n0 = Math.hypot(P0.x, P0.y) || 1, el = Math.hypot(E.x, E.y) || 1;
      const P = [P0, { x: P0.x + tx * .75 + P0.x / n0 * .2, y: P0.y + ty * .75 + P0.y / n0 * .2 },
                 { x: E.x + E.x / el * .9, y: E.y + E.y / el * .9 }, E];
      const pts = [P0], len = [0];
      let L = 0;
      for (let i = 1; i <= 32; i++) {
        const t = i / 32, u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
        const pt = { x: a * P[0].x + b * P[1].x + c * P[2].x + d * P[3].x, y: a * P[0].y + b * P[1].y + c * P[2].y + d * P[3].y };
        L += Math.hypot(pt.x - pts[i - 1].x, pt.y - pts[i - 1].y); pts.push(pt); len.push(L);
      }
      return { pts, len, L };
    }
    function buildPath(cr, rg) { cr.path = hookPath(rg, cr.A, cr.dir, cr.E); }
    function pathAt(path, u) {
      const { pts, len } = path;
      if (u <= 0) return pts[0];
      let i = 1; while (i < len.length - 1 && len[i] < u) i++;
      const k = clamp((u - len[i - 1]) / ((len[i] - len[i - 1]) || 1), 0, 1);
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * k, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * k };
    }
    // light that has run x radians past the peel point is this far along the hook (in R); it keeps accelerating
    const hookU = (rg, x) => rg.rad * x * (1 + CEL.accel * x);
    function celGreen() {
      const c = p.cel; if (!c || !c.jumpAt) return 0;
      const t = p.T - c.jumpAt;
      return t < .08 ? t / .08 : Math.exp(-(t - .08) / .5);
    }

    function updateCel(dt) {
      const c = p.cel, T = p.T, t = T - c.t0;
      if (p.mood.power !== 'on') { endCel(); return { s: 0, lift: 0 }; }
      spring(c.vis, c.phase === 'dive' ? 1 : 0, c.phase === 'dive' ? 40 : 4.5, c.phase === 'dive' ? 12 : 4.2, dt);   // the glow around fades out softly once all is in
      spring(c.bright, c.phase === 'dive' ? 1 : 0, 10, 6, dt);
      let entering = 0, allIn = true;
      c.rings.forEach((cr, i) => {
        const rg = RINGS[i];
        if (cr.state === 'orbit' && t >= cr.peelAt) {
          cr.state = 'peel'; cr.A = pickPeel(cr, rg); cr.ph0 = rg.phase; cr.mHead = cr.A - rg.phase;
          rg.tSpd = cr.dir * CEL.drain; rg.kSpd = CEL.kDrain;

        }
        if (cr.state === 'peel') {
          cr.D = Math.max(cr.D, cr.dir * (rg.phase - cr.ph0));
          buildPath(cr, rg);
          const a = CEL.accel, xL = (-1 + Math.sqrt(1 + 4 * a * cr.path.L / rg.rad)) / (2 * a);   // hookU(xL) = L
          cr.f = clamp((cr.D - xL) / TAU, 0, 1);    // share of the ring that is inside
          if (cr.f > 0 && !cr.inAt) cr.inAt = T;
          if (cr.f >= 1) cr.state = 'in'; else if (cr.f > 0) entering++;
        }
        if (cr.state !== 'in') allIn = false;
        spring(cr.eg, cr.state === 'peel' && cr.f > 0 ? 1 : 0, 70, 12, dt);
        spring(cr.fill, cr.state === 'in' ? 1 : cr.f, 14, 7, dt);
      });
      while (c.phase === 'dive' && c.looks.length && t >= c.looks[0].at) {   // the calm look up
        const lk = c.looks.shift();
        p.gaze = { x: lk.x, y: lk.y }; p.settleUntil = T + 1;   // glide, no quick saccade
        if (lk.blink) startBlink('quick', true);
      }
      // light pouring in: a stream of soft pushes from above, only downward (no sideways shake). Each one presses
      // the ball down a little; the floaty lift spring turns the series into a gentle bobbing that sinks in the air
      // while the light keeps coming, and floats back up once it stops.
      if (entering && T >= c.hitAt) {
        c.hitAt = T + rand(.11, .14);
        const k = Math.sqrt(entering);
        p.lift.v += 105 * k;
        c.eyeP.v += 2.6 * k;                         // the eyes swell a little with each push (height only)
        p.squash.v -= .42 * k;
      }
      let s = 0, lift = 0;
      if (c.phase === 'dive' && allIn) {
        c.phase = 'settle'; c.squeezeAt = T + CEL.settle;
        if (c.watch) { p.gaze = { x: 0, y: -.05 }; p.settleUntil = T + .3; }   // back to the viewer for the hop
      }
      if (c.phase === 'settle' && T >= c.squeezeAt) { c.phase = 'squeeze'; p.lift.v += 110; }   // a visible dip down
      if (c.phase === 'squeeze') {
        const k = clamp((T - c.squeezeAt) / CEL.squeeze, 0, 1);
        s = -.22 * easeInOut(k); lift = 14;
        if (k >= 1) {                                 // the happy hop
          c.phase = 'after'; c.jumpAt = T; c.happy.v += 5;   // the ^^ pops a little on the hop
          p.lift.v -= 540; p.squash.v += 3.6;
          p.eyes.forEach((e, i) => { e.dy.v += 540 * EYE[i].g; });
          spawnParts();
        }
      }
      // ^^ : pops in with a little overshoot; on the way out a short anticipation (the arcs flatten a bit),
      // then a quick snap back to the normal eyes
      const out = c.phase === 'after' ? T - (c.jumpAt + CEL.happy) : -1;
      if (c.phase === 'squeeze') { c.happy.x = easeInOut(clamp((T - c.squeezeAt) / CEL.squeeze, 0, 1)); c.happy.v = 0; }   // bends with the squash
      else if (c.phase !== 'after') { c.happy.x = 0; c.happy.v = 0; }   // normal eyes until the anticipation
      else if (out < 0) spring(c.happy, 1, 170, 13, dt);
      else if (out < CEL.antic) spring(c.happy, .6, 240, 26, dt);
      else spring(c.happy, 0, 1800, 75, dt);
      spring(c.eyeP, 0, 320, 16, dt);
      updateParts(dt);
      if (c.phase === 'after' && T > c.jumpAt + CEL.happy && !c.parts.length && c.happy.x < .005) endCel();   // eyes fully back first
      return { s, lift };
    }

    // ring particles at the hop: each on its own tilted orbit around the ball, spinning out and slowing down
    function spawnParts() {
      for (let i = 0; i < CEL.parts; i++) {
        const rg = RINGS[i % 3];
        p.cel.parts.push({
          hue: rg.h0 + Math.random() * (rg.h1 - rg.h0), node: rand(0, TAU), incl: rand(.5, 1.2),
          th: rand(0, TAU), w: (Math.random() < .5 ? -1 : 1) * rand(2.2, 4), r0: rand(.85, 1.02), r1: rand(1.3, 1.85),
          rise: rand(.05, .22), life: rand(1.1, 2), size: rand(2, 3.2), t: 0, acc: 0, trail: [], x: 0, y: 0, z: 0,
        });
      }
    }
    function updateParts(dt) {
      const c = p.cel;
      for (const q of c.parts) {
        q.t += dt; q.th += q.w * Math.exp(-.9 * q.t) * dt;
        const r = q.r0 + (q.r1 - q.r0) * easeOut(clamp(q.t / (q.life * .8), 0, 1));
        const x = Math.cos(q.th) * r, y0 = Math.sin(q.th) * r, y = y0 * Math.cos(q.incl);
        q.x = x * Math.cos(q.node) - y * Math.sin(q.node);
        q.y = x * Math.sin(q.node) + y * Math.cos(q.node) - q.rise * q.t;
        q.z = y0 * Math.sin(q.incl);
        q.acc += dt;
        if (q.acc > 1 / 60) { q.acc = 0; q.trail.unshift({ x: q.x, y: q.y }); if (q.trail.length > 9) q.trail.pop(); }
      }
      c.parts = c.parts.filter(q => q.t < q.life);
    }
    function drawParts(cx, cy, front) {
      ctx.save(); ctx.lineCap = 'round';
      for (const q of p.cel.parts) {
        if ((q.z >= 0) !== front) continue;
        const k = q.t / q.life, a = Math.min(1, q.t / .1) * (k > .5 ? 1 - (k - .5) / .5 : 1);
        const hx = cx + q.x * R, hy = cy + q.y * R;
        let lx = hx, ly = hy;
        q.trail.forEach((pt, j) => {                  // soft tail, thinner and fainter towards its end
          const f = 1 - (j + 1) / (q.trail.length + 1), x = cx + pt.x * R, y = cy + pt.y * R;
          ctx.strokeStyle = `hsla(${q.hue},100%,74%,${.55 * a * f})`; ctx.lineWidth = q.size * 1.5 * f + .3;
          ctx.beginPath(); ctx.moveTo(lx, ly); ctx.lineTo(x, y); ctx.stroke();
          lx = x; ly = y;
        });
        softEllipse(hx, hy, q.size * 3, q.size * 3, 0, [[0, `hsla(${q.hue},100%,82%,${.95 * a})`], [.35, `hsla(${q.hue},100%,70%,${.4 * a})`], [1, `hsla(${q.hue},100%,70%,0)`]]);
      }
      ctx.restore();
    }
    // the light that has left the orbit: along the hook, faster and faster, thinning out as it sinks in
    function drawStreams(cx, cy) {
      const step = TAU / RING_N, t = p.T;
      ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      p.cel.rings.forEach((cr, i) => {
        if (cr.state !== 'peel' || !cr.path) return;
        const rg = RINGS[i], L = cr.path.L, hue = ringHue(rg, cr.A);
        for (let d0 = 0; d0 < Math.min(cr.D, TAU); d0 += step) {
          const u0 = hookU(rg, cr.D - d0), u1 = hookU(rg, Math.max(0, cr.D - d0 - step));
          if (u1 >= L) continue;                      // already inside
          const fa = cr.mHead - cr.dir * (d0 + step / 2);
          const d = Math.sin(3 * fa + rg.ph) + .6 * Math.sin(7 * fa - p.patT * .9 + rg.ph * 2) + .35 * Math.sin(13 * fa + p.patT * 1.7);
          if (d <= -.75) continue;                    // the ring's own gaps travel with it
          const ua = Math.min(u0, L), um = (ua + u1) / 2;
          const near = clamp((L - um) / .45, 0, 1), w = .3 + .7 * near, al = .35 + .65 * near;
          if (d > -.25) {
            const n = Math.max(1, Math.ceil((ua - u1) / .06));
            ctx.beginPath();
            for (let j = 0; j <= n; j++) { const pt = pathAt(cr.path, u1 + (ua - u1) * j / n); ctx[j ? 'lineTo' : 'moveTo'](cx + pt.x * R, cy + pt.y * R); }
            ctx.strokeStyle = `hsla(${hue},95%,76%,${.3 * al})`; ctx.lineWidth = 12 * w; ctx.stroke();
            ctx.strokeStyle = `hsla(${hue},100%,82%,${al})`; ctx.lineWidth = 3.6 * w; ctx.stroke();
          } else {
            const pt = pathAt(cr.path, um), sz = (1.1 + 3.4 * (d + .75) * 2) * w;
            ctx.fillStyle = `hsla(${hue},100%,78%,${.9 * al})`;
            ctx.beginPath(); ctx.arc(cx + pt.x * R, cy + pt.y * R, sz, 0, TAU); ctx.fill();
          }
        }
      });
      ctx.restore();
    }
    // the spot where a ring pours in glows in its colour
    function drawEntry(cx, cy) {
      p.cel.rings.forEach((cr, i) => {
        const e = clamp(cr.eg.x, 0, 1.2); if (e < .01) return;
        const hue = ringHue(RINGS[i], cr.A), x = cx + cr.E.x * R, y = cy + cr.E.y * R;
        const fl = .85 + .15 * Math.sin(p.T * 31 + i * 2);
        softEllipse(x, y, R * .3, R * .26, 0, [[0, `hsla(${hue},100%,62%,${.62 * e * fl})`], [.45, `hsla(${hue},100%,62%,${.24 * e})`], [1, `hsla(${hue},100%,60%,0)`]]);
        softEllipse(x, y, R * .07, R * .06, 0, [[0, `rgba(255,255,255,${.9 * e})`], [1, 'rgba(255,255,255,0)']]);
      });
    }
    // light inside the ball, like the load glow: the ball is hollow and a light burns in its core.
    // Each ring's light flies from its entry spot into the core (a small glow of its colour that sinks in and
    // dissolves); every ring makes the core brighter and bigger. The core's colours drift through the rings'
    // palette (cyan - violet - magenta; no orange, that is the load glow), so it shimmers. The squash presses it together; after the hop it
    // fades and a short green core light takes over.
    function celLook(cx, cy, sx, sy) {
      const c = p.cel, T = p.T, blobs = [];
      const fade = c.jumpAt ? clamp(1 - (T - c.jumpAt) / .8, 0, 1) : 1;
      const sq = c.phase === 'squeeze' ? easeInOut(clamp((T - c.squeezeAt) / CEL.squeeze, 0, 1)) : c.phase === 'after' ? 1 - clamp((T - c.jumpAt) / .3, 0, 1) : 0;
      let level = 0;
      c.rings.forEach((cr, i) => {
        const f = clamp(cr.fill.x, 0, 1);
        level += f / 3;
        if (f < .01 || !cr.inAt) return;
        const mv = easeInOut(clamp((T - cr.inAt) / .9, 0, 1));
        if (mv >= 1) return;
        const rg = RINGS[i], hue = ringHue(rg, cr.A);
        const x = cr.E.x * .85 * (1 - mv) + .04 * mv, y = cr.E.y * .85 * (1 - mv) + .1 * mv;
        blobs.push({ x: cx + x * R * sx, y: cy + y * R * sy, r: R * (.2 - .08 * mv), hue, a: .55 * (1 - mv) * Math.min(1, f * 4) });
      });
      const ph = T * 1.1;
      const core = { k: Math.pow(level, .8) * fade * (1 + .25 * sq), sq,
                     h0: 185 + 155 * (.5 + .5 * Math.sin(ph)), h1: 185 + 155 * (.5 + .5 * Math.sin(ph + 2.2)) };
      return { blobs, core, green: celGreen() };
    }

    // ---------- virtual space ----------
    function makeLayer(paint) {
      const c = document.createElement('canvas'); c.width = W * dpr; c.height = H * dpr;
      const g = c.getContext('2d'); g.scale(dpr, dpr); paint(g); return c;
    }
    const bgBase = makeLayer(g => {
      const gr = g.createRadialGradient(W / 2, H * .46, 0, W / 2, H * .5, W * .62);
      gr.addColorStop(0, '#11141f'); gr.addColorStop(.35, '#0a0c14'); gr.addColorStop(.7, '#040509'); gr.addColorStop(1, '#000');
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    });
    const vignette = makeLayer(g => {
      const gr = g.createRadialGradient(W / 2, H / 2, H * .35, W / 2, H / 2, W * .62);
      gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,.55)');
      g.fillStyle = gr; g.fillRect(0, 0, W, H);
    });
    // very slow, faint colour clouds — give the darkness some depth
    const nebulae = [
      { c: [70, 85, 190], a: .11, r: 360, ox: -170, oy: -40, fx: .031, fy: .043, p: 0 },
      { c: [40, 125, 160], a: .065, r: 300, ox: 210, oy: 70, fx: .027, fy: .037, p: 2 },
      { c: [120, 70, 175], a: .06, r: 280, ox: 60, oy: -150, fx: .022, fy: .033, p: 4 },
    ];
    // floating motes in three depth layers (z: 0 far .. 1 near)
    const motes = [];
    for (let i = 0; i < 95; i++) {
      const z = Math.random() < .08 ? rand(.85, 1) : Math.pow(Math.random(), 1.6) * .8;
      motes.push({ x: rand(0, W), y: rand(0, H), z, tw: rand(.6, 1.8), ph: rand(0, TAU),
                   dx: rand(-3, 3), r: z > .85 ? rand(7, 14) : .5 + z * 1.6 });
    }
    function updateMotes(dt) {
      for (const m of motes) {
        m.y -= (2.5 + m.z * 9) * dt;
        m.x += (m.dx + Math.sin(p.T * .3 + m.ph) * 2) * dt * (.4 + m.z);
        const tv = p.thinkVis.x;
        if (tv > .02) {                               // thinking: motes near the head get pulled into a slow swirl
          const dx = m.x - p.x, dy = m.y - p.y, d = Math.hypot(dx, dy);
          if (d > 30 && d < 430) {
            const f = tv * (1 - d / 430) * (.4 + m.z);
            m.x += (-dy / d * 55 - dx / d * 9) * f * dt;
            m.y += (dx / d * 55 - dy / d * 9) * f * dt;
          }
        }
        if (m.y < -20) { m.y = H + 20; m.x = rand(0, W); }
        if (m.x < -20) m.x = W + 20; else if (m.x > W + 20) m.x = -20;
      }
    }
    function drawMotes(near) {
      const cam = p.x - CX, camY = p.y - CY;
      for (const m of motes) {
        if ((m.z > .85) !== near) continue;
        const px = m.x - cam * m.z * .35, py = m.y - camY * m.z * .25;
        const tw = .55 + .45 * Math.sin(p.T * m.tw + m.ph);
        if (near) softEllipse(px, py, m.r, m.r, 0, [[0, `rgba(190,205,255,${.07 * tw})`], [.6, `rgba(190,205,255,${.03 * tw})`], [1, 'rgba(190,205,255,0)']]);
        else { ctx.fillStyle = `rgba(200,212,255,${(.12 + m.z * .5) * tw})`; ctx.beginPath(); ctx.arc(px, py, m.r, 0, TAU); ctx.fill(); }
      }
    }

    // ---------- drawing helpers (handed to the character) ----------
    function softEllipse(x, y, rx, ry, rot, stops) {
      ctx.save(); ctx.translate(x, y); ctx.rotate(rot); ctx.scale(Math.max(rx, .01), Math.max(ry, .01));
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      for (const [o, c] of stops) g.addColorStop(o, c);
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 1, 0, TAU); ctx.fill(); ctx.restore();
    }
    // point on the head surface -> screen (gives the 2.5D turn).
    // k > 1 = the feature sticks out (muzzle, nose) and moves more when turning.
    function proj(theta, phi, yaw, pitch, cx, cy, rx, ry, k = .95) {
      const t = theta + yaw, ph = phi + pitch;
      const x = Math.sin(t) * Math.cos(ph), y = Math.sin(ph), z = Math.cos(t) * Math.cos(ph);
      const ct = Math.max(0, Math.cos(t)), cp = Math.max(0, Math.cos(ph));
      return { x: cx + x * rx * k, y: cy + y * ry * k, fx: Math.pow(ct, .8), fy: .35 + .65 * cp, z, ct: Math.cos(t) };
    }
    // white body lit from the upper-left
    function whiteFur(cx, cy, rx, ry, r) {
      const g = ctx.createRadialGradient(cx - rx * .38, cy - ry * .48, 0, cx - rx * .1, cy - ry * .1, r);
      g.addColorStop(0, '#ffffff'); g.addColorStop(.38, '#f6f7fc'); g.addColorStop(.68, '#dfe3ef'); g.addColorStop(.88, '#bcc3d8'); g.addColorStop(1, '#a3abc4');
      return g;
    }
    // core shadow (bottom-right) + cool ambient fill from below (the space glows back)
    function bodyShading(cx, cy, rx, ry) {
      softEllipse(cx + rx * .55, cy + ry * .7, rx * .9, ry * .6, -.5, [[0, 'rgba(100,108,145,.3)'], [1, 'rgba(100,108,145,0)']]);
      softEllipse(cx - rx * .1, cy + ry * 1.12, rx * .95, ry * .42, 0, [[0, 'rgba(160,185,255,.5)'], [.6, 'rgba(160,185,255,.16)'], [1, 'rgba(160,185,255,0)']]);
    }

    function draw() {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(bgBase, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      for (const n of nebulae) {
        const x = W / 2 + n.ox + Math.sin(p.T * n.fx * TAU + n.p) * 60 - (p.x - CX) * .08;
        const y = H / 2 + n.oy + Math.cos(p.T * n.fy * TAU + n.p) * 40;
        const [r, g, b] = n.c;
        softEllipse(x, y, n.r * 1.25, n.r, 0, [[0, `rgba(${r},${g},${b},${n.a})`], [.5, `rgba(${r},${g},${b},${n.a * .45})`], [1, `rgba(${r},${g},${b},0)`]]);
      }
      drawMotes(false);

      const s = p.squash.x;
      const cx = p.x, cy = p.y;
      // lean into the movement; during a spin also bank into the turn (and back on the overshoot)
      const lean = p.headX.x * .035 + clamp(p.velX * .006, -.08, .08) + clamp(p.spinB.v * .008, -.14, .14) + p.tilt.x;
      const smear = clamp(Math.abs(p.spinB.v) * .004, 0, .07);   // a fast turn stretches the body sideways

      // levitation glow under the pet: tighter and brighter when it dips, wider and fainter when it rises
      const dist = clamp(1 - (CY - cy) / 140, .3, 1.25) * clamp(1 - p.peekZ.x / .5, 0, 1);
      const hg = clamp(p.heatK.x, 0, 1) * .8;          // with load the glow under the pet warms up too
      const gc = `${Math.round(140 + 115 * hg)},${Math.round(160 - 25 * hg)},${Math.round(255 - 185 * hg)}`;
      softEllipse(cx, CY + R + ch.glow.dy, R * ch.glow.w * (1.25 - .25 * dist), 24, 0,
        [[0, `rgba(${gc},${.13 * dist})`], [.55, `rgba(${gc},${.05 * dist})`], [1, `rgba(${gc},0)`]]);

      const zoom = p.zoom.x * (1 + p.peekZ.x), heat = clamp(p.heatK.x, 0, 1), waitK = clamp(p.waitK.x, 0, 1);
      const sleepK = clamp(p.sleepK.x, 0, 1), offK = clamp(p.offK.x, 0, 1), crashK = clamp(p.crashK.x, 0, 1);
      const sx = (1 - s * .85) * (1 + smear), sy = (1 + s) * (1 - smear * .6);

      ctx.save();
      ctx.translate(cx, cy); ctx.scale(zoom, zoom); ctx.rotate(lean); ctx.translate(-cx, -cy);
      // aura: cool blue; pulses warm amber while waiting for the user; with load it takes the orange of the core
      const pulse = .5 + .5 * Math.sin(p.T * 2.4), hk = heat * .85;
      const ar = Math.round((185 + 70 * waitK) * (1 - hk) + 255 * hk), ag = Math.round((200 - 20 * waitK) * (1 - hk) + 135 * hk);
      const ab = Math.round((255 - 140 * waitK) * (1 - hk) + 60 * hk);
      const aa = (.11 + waitK * .1 * pulse + heat * .12) * (1 - .5 * sleepK);
      softEllipse(cx, cy + R * ch.aura.dy, R * ch.aura.r, R * ch.aura.r, 0, [[0, `rgba(${ar},${ag},${ab},${aa})`], [.55, `rgba(${ar},${ag},${ab},${aa * .36})`], [1, `rgba(${ar},${ag},${ab},0)`]]);

      // load: a soft warm glow all around the silhouette (the body covers its inner part)
      if (heat > .01) {
        const fl = .95 + .05 * Math.sin(p.T * 2.3);
        softEllipse(cx, cy, R * sx * 1.5, R * sy * 1.5, 0, [[0, 'rgba(255,140,60,0)'], [.6, `rgba(255,140,60,${.26 * heat * fl})`],
          [.75, `rgba(255,125,50,${.1 * heat * fl})`], [1, 'rgba(255,110,40,0)']]);
      }
      // thinking: the space around the head lights up softly
      const tv = (p.wr ? 0 : ringVis()) * (1 + .5 * (p.cel ? clamp(p.cel.bright.x, 0, 1) : 0));
      if (tv > .02) {
        const pl = .75 + .25 * Math.sin(p.T * 1.4);
        softEllipse(cx, cy, R * 1.95, R * 1.95, 0, [[0, 'rgba(150,140,255,0)'], [.42, `rgba(150,140,255,${.09 * tv * pl})`], [.62, `rgba(120,190,255,${.06 * tv})`], [1, 'rgba(120,190,255,0)']]);
      }
      if (p.cel) {
        const gk = celGreen();                        // the hop: a short soft green glow around the pet
        if (gk > .01) softEllipse(cx, cy, R * 2.05, R * 2.05, 0, [[0, 'rgba(120,255,170,0)'], [.42, `rgba(120,255,170,${.24 * gk})`],
          [.62, `rgba(100,235,160,${.1 * gk})`], [1, 'rgba(100,235,160,0)']]);
        drawParts(cx, cy, false);                     // ring particles behind the ball
      }
      drawWaitSparks(cx, cy, false);
      drawRings(cx, cy, false);                       // back halves of the rings, behind the head
      ch.draw({
        ctx, p, R, cx, cy, s, sx, sy, heat,
        yaw: p.lookX.x * .5 + p.spinB.x, pitch: p.lookY.x * .36,           // where the face points
        eyes: p.eyes.map(e => ({ yaw: e.yaw.x, dy: e.dy.x })),             // each eye, with its own lag (left, right)
        hyaw: p.headX.x * .5 + p.spinB.x, hpitch: p.headY.x * .36,         // rest of the face (muzzle, ears)
        closure: Math.max(blinkClosure(), sleepK, offK, crashK * .75),
        squint: clamp(p.squint.x, 0, 1.3),              // 0 = idle eyes, 1 = reading squint
        wide: clamp(p.wide.x, 0, 2.2),                  // pondering: eyes a touch taller
        happy: Math.max(p.cel ? clamp(p.cel.happy.x, 0, 1.2) : 0, clamp(p.joy.x, 0, 1.2)),
        puzzle: clamp(p.puzzleK.x, 0, 1.15), puzzleSide: p.puzzleSide,   // "huh?" eyes (puzzleSide: the eye that shrinks)
        eyePulse: p.cel ? clamp(p.cel.eyeP.x, -.1, .25) : 0,   // eyes swell in the rhythm of the pushes  // ^^ eyes
        celeb: p.cel ? celLook(cx, cy, sx, sy) : null,   // light inside the ball
        softEllipse, proj, whiteFur, bodyShading,
      });
      drawRings(cx, cy, true);                        // ... front halves over it
      drawWaitSparks(cx, cy, true);
      if (p.cel) { drawEntry(cx, cy); drawStreams(cx, cy); drawParts(cx, cy, true); }
      drawAbsorb(cx, cy);
      drawHud(cx, cy);                                // reading strip in front of the eyes, over everything
      ctx.restore();

      drawFx(cx, cy, 0, 0, 'z');
      drawMotes(true);                                // out-of-focus motes in front
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.drawImage(vignette, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (ch.overlay) ch.overlay(ctx, p);             // side panels etc.
      if (sleepK > .01) { ctx.fillStyle = `rgba(0,0,8,${.38 * sleepK})`; ctx.fillRect(0, 0, W, H); }
      if (crashK > .01) { ctx.fillStyle = `rgba(255,40,50,${crashK * rand(.06, .18)})`; ctx.fillRect(0, 0, W, H); }
      if (offK > .01) { ctx.fillStyle = `rgba(0,0,0,${.97 * offK})`; ctx.fillRect(0, 0, W, H); }
    }

    // ---------- loop + debug buttons ----------
    const fpsEl = document.createElement('span'); fpsEl.className = 'fps';
    const buttons = [
      ['Взлёт', () => startAction(false)],
      ['Пируэт', () => startAction(true)],
      ['Моргнуть', () => { p.blinks = []; startBlink('quick'); }],
      ['Готово', () => p.trigger({ type: 'celebrate', count: 1 })],
      ['Прыжки', () => p.trigger({ type: 'hop' })],
      ['Вернулся', () => p.trigger({ type: 'userBack' })],
      ['К камере', () => p.trigger({ type: 'peek' })],
      ...ch.buttons,
      ['Посмотреть в сторону', () => pickGaze(true)],
      ['Замедлить ×0.25', (_, el) => { p.speed = p.speed === 1 ? .25 : 1; el.classList.toggle('on', p.speed !== 1); }],
    ];
    for (const [label, fn] of buttons) {
      const b = document.createElement('button'); b.textContent = label;
      b.onclick = () => fn(p, b);
      bar.appendChild(b);
    }
    bar.appendChild(fpsEl);

    let last = performance.now(), fpsAcc = 0, fpsN = 0;
    function frame(now) {
      const raw = Math.min(.05, (now - last) / 1000); last = now;
      const dt = raw * p.speed, steps = 4;
      for (let i = 0; i < steps; i++) update(dt / steps);
      updateMotes(dt);
      draw();
      fpsAcc += raw; fpsN++;
      if (fpsAcc > .5) { fpsEl.textContent = Math.round(fpsN / fpsAcc) + ' fps'; fpsAcc = 0; fpsN = 0; }
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);

    // handles for debugging from the console: pet.api.update(1/240), pet.api.draw() ...
    p.api = { update, draw, pickGaze, startBlink, startAction, rings: RINGS, ringPoint, ringPointStd };
    window.pet = p;
    return p;
  }

  window.CyberPet = { start, util: { W, H, TAU, rand, clamp, easeIn, easeOut, easeInOut, S, spring } };
})();
