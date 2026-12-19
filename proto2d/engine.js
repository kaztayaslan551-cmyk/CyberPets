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
      breathPh: 0, knocks: [], fx: [], nextZ: 0, celebrateQueued: 0,
      // thinking: concentration (concK), squint, head tilt, reading pattern, variations, absorbed particles
      concK: S(), squint: S(), tilt: S(), thinkSide: 1, readStep: 0, readLine: 0,
      nextThinkVar: 0, tiltUntil: 0, tiltDir: 1, hmmUntil: 0, wasThinking: false,
      readPhase: 'read', readUntil: 0, turnUntil: 0, segLeft: 2, wasReading: false, unsquintAt: 0,
      readSlow: false, burstUntil: 0, nextBurst: 0,      // reading speed: fast by default, rare slow segments, bursts
      wide: S(), ringSlow: S(1),
      absorb: [], flashes: [], nextAbsorb: 0,
    };
    // yaw spring (k, d), vertical spring (kd, dd), how much the eye is thrown by body acceleration (g)
    const EYE = [{ k: 1000, d: 19, kd: 210, dd: 11, g: .22 }, { k: 600, d: 16, kd: 160, dd: 9, g: .17 }];

    // ---------- behaviour ----------
    function pickGaze(force) {
      const r = Math.random();
      let nx, ny, hold;
      const m = p.mood;
      if (!force && m.power === 'sleep') { p.gaze = { x: 0, y: .5 }; p.nextGaze = p.T + 2; return; }
      if (!force && m.attention === 'waiting' && m.power === 'on') {          // looks at you and waits
        p.gaze = { x: rand(-.06, .06), y: rand(-.02, .06) }; p.nextGaze = p.T + rand(1.5, 3); return;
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

    function update(dt) {
      p.T += dt;
      const T = p.T, act = p.act;

      if (T > p.nextGaze && act.phase === 'idle') pickGaze(false);
      if (T > p.nextMicro) {
        if (p.concK.x > .5 && p.readPhase === 'ponder') {   // making sense of it: the gaze is fixed
          p.micro = { x: 0, y: 0 }; p.nextMicro = T + .5;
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
      if (T > p.nextBlink && !p.spin.on && on) {
        const r = Math.random();
        startBlink(p.concK.x > .5 ? (r < .8 ? 'slow' : 'quick') : r < .72 ? 'quick' : r < .88 ? 'double' : 'sleepy');
      }
      // thinking: concentration and its small variations every 20-40 s (look to the other side / tilt / "hmm")
      const thinking = on && m.attention === 'thinking';
      if (thinking && !p.wasThinking) {
        p.thinkSide = Math.random() < .5 ? -1 : 1; p.nextGaze = T; p.nextThinkVar = T + rand(12, 22);
        p.readPhase = 'read'; p.readUntil = T + rand(2.5, 6.5); p.segLeft = pick(PONDER_EVERY);
        p.readSlow = false; p.nextBurst = T + rand(.8, 2.5);
      }
      p.wasThinking = thinking;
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
      spring(p.concK, thinking ? 1 : 0, 14, 7, dt);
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
      spring(p.wide, pondering ? 1 : 0, 30, 9, dt);                 // pondering: eyes a touch taller
      spring(p.ringSlow, pondering ? .3 : 1, 4, 4, dt);            // ... and the rings slow down
      spring(p.tilt, thinking && T < p.tiltUntil ? p.tiltDir * .11 : 0, 18, 6.5, dt);
      if (p.thinkVis.x > .6 && T > p.nextAbsorb) spawnAbsorb();
      // random boosts / spins only when calm; a queued celebration goes first
      if (act.phase === 'idle' && on && p.celebrateQueued) { startAction(true); p.celebrateQueued = 0; }
      if (T > p.nextAction && act.phase === 'idle') {
        if (on && m.attention === 'idle') startAction(Math.random() < .4); else p.nextAction = T + rand(5, 9);
      }

      // mood blends (springs, so every state flows into every other)
      spring(p.thinkVis, on && m.thinkCount > 0 ? (m.attention === 'thinking' ? 1 : .5) : 0, 30, 11, dt);
      spring(p.waitK, on && m.attention === 'waiting' ? 1 : 0, 40, 12, dt);
      spring(p.sleepK, m.power === 'sleep' ? 1 : 0, 6, 5, dt);
      spring(p.offK, m.power === 'off' ? 1 : 0, 8, 6, dt);
      spring(p.crashK, m.power === 'crash' ? 1 : 0, 30, 10, dt);
      spring(p.heatK, m.heat, 6, 5, dt);
      const heat = clamp(p.heatK.x, 0, 1), sleepK = clamp(p.sleepK.x, 0, 1), offK = clamp(p.offK.x, 0, 1), waitK = clamp(p.waitK.x, 0, 1);

      // waiting: knock-knock towards the viewer
      while (p.knocks.length && p.knocks[0] <= T) {
        p.knocks.shift();
        p.zoom.v += 1.5; p.squash.v -= 2.4;
        p.eyes.forEach((e, i) => { e.dy.v += 60 * (i ? .8 : 1); });
      }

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

      // breathing: slightly faster inhale, slower exhale; faster and deeper when hot, slow and deep asleep
      const period = 3.9 * (1 - sleepK) + 6 * sleepK;
      p.breathPh = (p.breathPh + dt / period) % 1;
      const ph = p.breathPh;
      const br = ph < .42 ? easeInOut(ph / .42) : 1 - easeInOut((ph - .42) / .58);
      const breath = (br - .5) * ch.breath * (1 + .5 * sleepK);

      // hover: slow, non-repeating drift (sum of incommensurate sines); calmer asleep, lower when asleep / off
      const calm = 1 - .6 * sleepK;
      let hx = (16 * Math.sin(T * .29) + 6 * Math.sin(T * .71 + 1.3)) * calm;
      const hy = (9 * Math.sin(T * TAU / 4.8) + 3 * Math.sin(T * TAU / 2.3 + .7)) * calm + 40 * sleepK + 30 * offK - 10 * waitK;
      if (p.crashK.x > .05) hx += rand(-7, 7) * p.crashK.x;                    // glitch shake

      const liftAcc = 34 * (liftTarget - p.lift.x) - 4.6 * p.lift.v;
      spring(p.lift, liftTarget, 34, 4.6, dt);
      const px = p.x, py = p.y;
      p.x = CX + hx; p.y = CY + hy + p.lift.x;
      if (dt > 0) { p.velX = (p.x - px) / dt; p.velY = (p.y - py) / dt; }
      const sVel = clamp(-p.velY * ch.stretch.k, ch.stretch.min, ch.stretch.max);   // vertical speed stretches the body

      // reading: crisp saccades — the eyes jump to the next word in ~40 ms and hold still (fixation), instead of
      // gliding; that stop-and-go is what makes it read as "reading"
      const crisp = thinking && p.readPhase !== 'ponder' && p.concK.x > .5;
      const lk = crisp ? 9000 : 520, ld = crisp ? 1.4 * Math.sqrt(9000) : 40;   // ~30 ms jumps, then still
      spring(p.lookX, p.gaze.x + p.micro.x, lk, ld, dt);
      spring(p.lookY, gy + p.micro.y, lk, ld, dt);
      const sway = Math.sin(T * .55) * .05 + Math.sin(T * .23 + 1) * .03;
      spring(p.headX, p.gaze.x * .9 + sway, 50, 10.5, dt);   // the head ends up where the eyes are, only lags
      spring(p.headY, gy * .85, 50, 10.5, dt);
      spring(p.squash, breath + sExtra + sVel, 230, 7.5, dt);
      spring(p.zoom, 1 + .1 * waitK - .15 * offK, 120, 14, dt);
      updateFx(dt, heat, sleepK);
      updateEmbers(dt, heat);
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
        e.dy.v += -liftAcc * c.g * dt;              // body accelerates up -> eyes sink, and the other way round
        spring(e.dy, 0, c.kd, c.dd, dt);
      });

      if (ch.update) ch.update(p, dt);
    }

    // ---------- mood input (called by the simulator / firmware glue) ----------
    p.setMood = mood => Object.assign(p.mood, mood);
    p.trigger = ev => {
      if (ev.type === 'waitIntro') p.knocks.push(p.T + .05, p.T + .33);
      else if (ev.type === 'waitNod') p.knocks.push(p.T + .05);
      else if (ev.type === 'waitNudge') p.knocks.push(p.T + .05, p.T + .33, p.T + .61);
      else if (ev.type === 'celebrate') {
        p.celebrateQueued = 1;
        burst(14 + 8 * Math.min(4, ev.count - 1));
      } else if (ev.type === 'power' && ev.to === 'on' && ev.from !== 'on') {
        p.squash.v += 2.6; p.blinks = []; startBlink('double');                // waking up: stretch and blink
      }
    };

    // ---------- effects: celebration sparkles, sleep bubbles ----------
    function burst(n) {
      for (let i = 0; i < n; i++) {
        const a = rand(0, TAU), v = rand(170, 330);
        p.fx.push({ kind: 'spark', x: p.x + Math.cos(a) * R * .9, y: p.y + Math.sin(a) * R * .9, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, t: 0, life: rand(.8, 1.3), r: rand(2.5, 5) });
      }
    }
    function updateFx(dt, heat, sleepK) {
      if (sleepK > .7 && p.T > p.nextZ) {
        p.fx.push({ kind: 'z', x: p.x + R * .55, y: p.y - R * .75, t: 0, life: 3.2, r: rand(4, 7), ph: rand(0, TAU) });
        p.nextZ = p.T + rand(1.1, 1.8);
      }
      for (const f of p.fx) {
        f.t += dt;
        if (f.kind === 'spark') { f.vx *= Math.exp(-2.6 * dt); f.vy = f.vy * Math.exp(-2.6 * dt) + 90 * dt; f.x += f.vx * dt; f.y += f.vy * dt; }
        else if (f.kind === 'z') { f.y -= 22 * dt; f.x += Math.sin(p.T * 1.7 + f.ph) * 8 * dt; }
      }
      p.fx = p.fx.filter(f => f.t < f.life);
    }
    function drawFx(cx, cy, rx, ry, kind) {
      for (const f of p.fx) {
        if (f.kind !== kind) continue;
        if (kind === 'spark') {
          const a = 1 - f.t / f.life;
          softEllipse(f.x, f.y, f.r * 3, f.r * 3, 0, [[0, `rgba(255,236,170,${.9 * a})`], [.3, `rgba(255,220,140,${.45 * a})`], [1, 'rgba(255,220,140,0)']]);
        } else if (kind === 'z') {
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
        if (T > rg.next) {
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
        if (T > rg.nextSpd && !rg.seq.length) {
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
    function ringPoint(rg, a) {                       // point of a ring in units of its radius; z > 0 = in front
      const t = p.T;
      const node = rg.node.x + t * .045, incl = rg.incl.x, yaw = rg.yaw.x + .2 * Math.sin(t * .11);   // + shared precession
      const x = Math.cos(a), y0 = Math.sin(a);
      const y = y0 * Math.cos(incl), z = y0 * Math.sin(incl);
      const xr = x * Math.cos(yaw) + z * Math.sin(yaw), zr = -x * Math.sin(yaw) + z * Math.cos(yaw);
      return { x: xr * Math.cos(node) - y * Math.sin(node), y: xr * Math.sin(node) + y * Math.cos(node), z: zr };
    }
    function ringHue(rg, a) { return rg.h0 + (rg.h1 - rg.h0) * (.5 + .5 * Math.sin(a + p.T * .4 + rg.ph)); }
    const RING_N = 110;
    function drawRings(cx, cy, front) {
      const vis = clamp(p.thinkVis.x, 0, 1);
      if (vis < .02) return;
      const t = p.T, pts = [[], [], []];
      ctx.save(); ctx.lineCap = 'round';
      RINGS.forEach((rg, r) => {
        const rad = R * rg.rad * (.78 + .22 * vis);   // rings grow out of / shrink into the head
        let prev = ringPoint(rg, 0);
        for (let k = 0; k < RING_N; k++) {
          const a1 = (k + 1) / RING_N * TAU, am = (k + .5) / RING_N * TAU;
          const q = ringPoint(rg, a1);
          const zm = (prev.z + q.z) / 2;
          if ((zm >= 0) === front) {
            const fa = am - rg.phase;                     // the gap pattern travels along the ring
            const d = Math.sin(3 * fa + rg.ph) + .6 * Math.sin(7 * fa - t * .9 + rg.ph * 2) + .35 * Math.sin(13 * fa + t * 1.7);
            if (d > -.75) {                               // ~80 % of the ring is drawn, the rest are gaps
              const hue = ringHue(rg, am), depth = .55 + .45 * zm;
              // during a burst the ring glows unevenly: bright patches running along it, flickering
              const un = clamp(rg.glow.x, 0, 1) * clamp((.5 + .5 * Math.sin(5 * am - t * 6 + rg.ph * 3)) * (.65 + .35 * Math.sin(t * 13 + am * 11)), 0, 1);
              const al = vis * depth * (1 + 1.3 * un);
              const x0 = cx + prev.x * rad, y0 = cy + prev.y * rad, x1 = cx + q.x * rad, y1 = cy + q.y * rad;
              if (d > -.25) {                             // a solid stretch of line, with a soft glow
                ctx.strokeStyle = `hsla(${hue},95%,${66 + 14 * un}%,${.16 * al * (1 + 1.5 * un)})`; ctx.lineWidth = 9 * depth * (1 + .8 * un);
                ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
                ctx.strokeStyle = `hsla(${hue},100%,${70 + 18 * un}%,${Math.min(1, .92 * al)})`; ctx.lineWidth = 3.3 * depth * (1 + .35 * un);
                ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
              } else {                                    // ... that breaks up into particles
                const sz = (1.1 + 3.4 * (d + .75) * 2) * depth;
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
      let active = p.concK.x > .5 && p.readPhase !== 'ponder';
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
    // ---------- PC load: a processor far away behind glass, lighting the room ----------
    // The pet does not react to load. Instead, with load a big processor shows up in the distance behind the pet,
    // as if behind a glass wall, in warm orange light: the die glows, the room fills with a soft orange light and
    // small embers drift from the processor towards us. Geometry is a real perspective projection of a flat chip;
    // the chip itself is drawn once into cached layers (dark body, hot glow), per frame only alpha/flicker change.
    const CPU = { x: W / 2, y: 236, S: 205, tilt: .8, yaw: .34, f: 900 };
    function cpuPt(u, v) {                            // chip plane (u, v in -1..1) -> screen, perspective
      const x = u * CPU.S, y = v * CPU.S;
      const y1 = y * Math.cos(CPU.tilt), z1 = -y * Math.sin(CPU.tilt);   // top edge tilted away from us
      const x2 = x * Math.cos(CPU.yaw) + z1 * Math.sin(CPU.yaw), z2 = -x * Math.sin(CPU.yaw) + z1 * Math.cos(CPU.yaw);
      const k = CPU.f / (CPU.f + z2);
      return { x: CPU.x + x2 * k, y: CPU.y + y1 * k };
    }
    function cpuRect(g, u0, v0, u1, v1) {
      const a = cpuPt(u0, v0), b = cpuPt(u1, v0), c = cpuPt(u1, v1), d = cpuPt(u0, v1);
      g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.lineTo(c.x, c.y); g.lineTo(d.x, d.y); g.closePath();
    }
    function cpuLine(g, pts) { g.beginPath(); pts.forEach(([u, v], i) => { const q = cpuPt(u, v); i ? g.lineTo(q.x, q.y) : g.moveTo(q.x, q.y); }); }
    function blurred(src, px) { return makeLayer(g => { g.setTransform(1, 0, 0, 1, 0, 0); g.filter = `blur(${px * dpr}px)`; g.drawImage(src, 0, 0); }); }
    const PADS = 15;
    function eachPad(fn) {                            // contact pads along the four edges
      for (let i = 0; i < PADS; i++) {
        const u = -.84 + i * 1.68 / (PADS - 1);
        fn(u, -.94, 'h'); fn(u, .94, 'h'); fn(-.94, u, 'v'); fn(.94, u, 'v');
      }
    }
    const cpuBody = blurred(makeLayer(g => {
      cpuRect(g, -1, -1, 1, 1); g.fillStyle = '#140f0b'; g.fill();                    // substrate
      g.strokeStyle = 'rgba(255,150,80,.35)'; g.lineWidth = 1.5; g.stroke();
      eachPad((u, v, o) => {                                                          // gold pads
        o === 'h' ? cpuRect(g, u - .032, v - .045, u + .032, v + .045) : cpuRect(g, u - .045, v - .032, u + .045, v + .032);
        g.fillStyle = 'rgba(205,140,70,.38)'; g.fill();
      });
      for (const [u, v] of [[-.86, -.8], [.8, -.86], [.86, .78], [-.8, .86], [-.86, .3], [.86, -.3]]) {   // tiny SMD parts
        cpuRect(g, u - .03, v - .018, u + .03, v + .018); g.fillStyle = '#2b2018'; g.fill();
      }
      cpuRect(g, -.74, -.74, .74, .74);                                               // heat spreader (metal lid)
      const a = cpuPt(-.74, -.74), b = cpuPt(.74, .74);
      const m = g.createLinearGradient(a.x, a.y, b.x, b.y);
      m.addColorStop(0, '#45362b'); m.addColorStop(.5, '#2a211a'); m.addColorStop(1, '#1a1410');
      g.fillStyle = m; g.fill();
      g.strokeStyle = 'rgba(255,195,140,.28)'; g.lineWidth = 1.2; g.stroke();
      cpuRect(g, -.69, -.69, .69, .69); g.strokeStyle = 'rgba(0,0,0,.35)'; g.lineWidth = 1; g.stroke();   // bevel
      for (let i = 0; i < 3; i++) { cpuLine(g, [[-.6, .45 + i * .07], [-.6 + (i === 1 ? .5 : .75), .45 + i * .07]]); g.strokeStyle = 'rgba(255,200,150,.12)'; g.lineWidth = 1.4; g.stroke(); }  // engraving
      cpuRect(g, -.31, -.31, .31, .31); g.strokeStyle = 'rgba(255,170,100,.3)'; g.lineWidth = 1; g.stroke();  // die window
    }), 2.2);                                         // soft: it is far away, behind glass
    const cpuHotSharp = makeLayer(g => {
      const c = cpuPt(0, 0), e = cpuPt(.31, .31);
      const r = Math.hypot(e.x - c.x, e.y - c.y);
      cpuRect(g, -.3, -.3, .3, .3);                                                    // the die, glowing
      const d = g.createRadialGradient(c.x, c.y, 0, c.x, c.y, r * 1.1);
      d.addColorStop(0, '#fff1c4'); d.addColorStop(.35, '#ffc263'); d.addColorStop(.75, '#ff7a2a'); d.addColorStop(1, '#d9481a');
      g.fillStyle = d; g.fill();
      g.strokeStyle = 'rgba(255,245,215,.55)'; g.lineWidth = 1;                        // cores
      for (const q of [-.15, 0, .15]) { cpuLine(g, [[q, -.28], [q, .28]]); g.stroke(); cpuLine(g, [[-.28, q], [.28, q]]); g.stroke(); }
      g.strokeStyle = 'rgba(255,150,60,.55)'; g.lineWidth = 1.1;                       // traces from the die to the pads
      eachPad((u, v, o) => {
        const s = o === 'h' ? Math.sign(v) : Math.sign(u), w = o === 'h' ? u : v;
        const inner = Math.max(-.27, Math.min(.27, w * .32));
        const path = o === 'h' ? [[inner, s * .31], [inner, s * .5], [w, s * .5 + s * (Math.abs(w - inner) * .5)], [w, v - s * .05]]
                               : [[s * .31, inner], [s * .5, inner], [s * .5 + s * (Math.abs(w - inner) * .5), w], [u - s * .05, w]];
        cpuLine(g, path); g.stroke();
      });
      eachPad((u, v, o) => {                                                           // hot glints on the pads
        o === 'h' ? cpuRect(g, u - .02, v - .03, u + .02, v + .03) : cpuRect(g, u - .03, v - .02, u + .03, v + .02);
        g.fillStyle = 'rgba(255,190,110,.6)'; g.fill();
      });
    });
    const cpuHot = blurred(cpuHotSharp, 2), cpuBloom = blurred(cpuHotSharp, 26);
    // the glass between us and the processor: a cool tint and a few soft diagonal reflections
    const glass = makeLayer(g => {
      g.fillStyle = 'rgba(120,150,200,.035)'; g.fillRect(0, 0, W, H);
      for (const [x, w, a] of [[140, 90, .05], [300, 26, .045], [610, 140, .035], [830, 40, .05]]) {
        const gr = g.createLinearGradient(x, 0, x + w, 0);
        gr.addColorStop(0, 'rgba(255,255,255,0)'); gr.addColorStop(.5, `rgba(230,240,255,${a})`); gr.addColorStop(1, 'rgba(255,255,255,0)');
        g.save(); g.transform(1, 0, -.45, 1, 0, 0); g.fillStyle = gr; g.fillRect(x, 0, w, H); g.restore();
      }
    });
    const embers = [];
    function updateEmbers(dt, heat) {
      if (heat > .05) {
        const n = 20 * heat * dt;                     // embers per frame, on average
        for (let i = 0; i < 3; i++) if (Math.random() < n / 3 && embers.length < 90) {
          const s = cpuPt(rand(-.7, .7), rand(-.7, .7)), dx = s.x - CPU.x, dy = s.y - CPU.y, d = Math.hypot(dx, dy) || 1;
          const a = Math.atan2(dy, dx) + rand(-.6, .6);
          embers.push({ x0: s.x, y0: s.y, ax: Math.cos(a), ay: Math.sin(a), spread: rand(260, 560), rise: rand(40, 170),
                        t: 0, life: rand(2.2, 4), ph: rand(0, TAU), hue: rand(22, 44), sz: rand(.8, 1.3) });
        }
      }
      for (const e of embers) e.t += dt;
      for (let i = embers.length - 1; i >= 0; i--) if (embers[i].t >= embers[i].life) embers.splice(i, 1);
    }
    function drawEmbers(front) {                      // z: 0 at the processor .. 1 at us; the pet is at about .6
      for (const e of embers) {
        const z = e.t / e.life;
        if ((z >= .6) !== front) continue;
        const k = Math.pow(z, 1.7), x = e.x0 + e.ax * e.spread * k + Math.sin(p.T * 2 + e.ph) * 6 * z, y = e.y0 + e.ay * e.spread * k * .7 - e.rise * z;
        const s = (1.1 + 3.8 * Math.pow(z, 1.5)) * e.sz;
        const a = (1 - Math.pow(z, 3)) * (.6 + .4 * Math.sin(p.T * 19 + e.ph)) * Math.min(1, z * 8);
        softEllipse(x, y, s * 3.2, s * 3.2, 0, [[0, `hsla(${e.hue},100%,62%,${.5 * a})`], [1, `hsla(${e.hue},100%,55%,0)`]]);
        softEllipse(x, y, s, s, 0, [[0, `hsla(${e.hue + 12},100%,88%,${a})`], [1, `hsla(${e.hue},100%,70%,0)`]]);
      }
    }
    function drawCpu(heat) {
      if (heat < .01) return;
      const vis = clamp(heat / .5, 0, 1), fl = .88 + .07 * Math.sin(p.T * 3.1) + .05 * Math.sin(p.T * 7.7);
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalCompositeOperation = 'lighter';       // the room fills with warm light (background only)
      const gx = CPU.x * dpr, gy = CPU.y * dpr;
      let gr = ctx.createRadialGradient(gx, gy, 0, gx, gy, 700 * dpr);
      gr.addColorStop(0, `rgba(255,150,70,${.34 * heat * fl})`); gr.addColorStop(.45, `rgba(255,110,45,${.13 * heat})`); gr.addColorStop(1, 'rgba(255,90,40,0)');
      ctx.fillStyle = gr; ctx.fillRect(0, 0, W * dpr, H * dpr);
      ctx.fillStyle = `rgba(255,120,60,${.045 * heat})`; ctx.fillRect(0, 0, W * dpr, H * dpr);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = .6 * vis; ctx.drawImage(cpuBody, 0, 0);
      ctx.globalCompositeOperation = 'lighter';
      ctx.globalAlpha = heat * fl; ctx.drawImage(cpuHot, 0, 0);
      ctx.globalAlpha = heat * fl; ctx.drawImage(cpuBloom, 0, 0); ctx.drawImage(cpuBloom, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
      ctx.globalAlpha = vis; ctx.drawImage(glass, 0, 0);
      ctx.restore();
      // the hot die is hidden behind the pet: its light spills around the pet's silhouette (back light)
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      softEllipse(p.x, p.y - R * .08, R * 1.32, R * 1.3, 0, [[0, 'rgba(255,140,60,0)'], [.68, 'rgba(255,140,60,0)'],
        [.78, `rgba(255,150,70,${.3 * heat * fl})`], [1, 'rgba(255,120,50,0)']]);
      ctx.restore();
    }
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
      drawCpu(clamp(p.heatK.x, 0, 1));                // load: processor behind glass, warm room light
      drawEmbers(false);                              // embers still behind the pet

      const s = p.squash.x;
      const cx = p.x, cy = p.y;
      // lean into the movement; during a spin also bank into the turn (and back on the overshoot)
      const lean = p.headX.x * .035 + clamp(p.velX * .006, -.08, .08) + clamp(p.spinB.v * .008, -.14, .14) + p.tilt.x;
      const smear = clamp(Math.abs(p.spinB.v) * .004, 0, .07);   // a fast turn stretches the body sideways

      // levitation glow under the pet: tighter and brighter when it dips, wider and fainter when it rises
      const dist = clamp(1 - (CY - cy) / 140, .3, 1.25);
      softEllipse(cx, CY + R + ch.glow.dy, R * ch.glow.w * (1.25 - .25 * dist), 24, 0,
        [[0, `rgba(140,160,255,${.13 * dist})`], [.55, `rgba(120,140,255,${.05 * dist})`], [1, 'rgba(120,140,255,0)']]);

      const zoom = p.zoom.x, heat = clamp(p.heatK.x, 0, 1), waitK = clamp(p.waitK.x, 0, 1);
      const sleepK = clamp(p.sleepK.x, 0, 1), offK = clamp(p.offK.x, 0, 1), crashK = clamp(p.crashK.x, 0, 1);
      const sx = (1 - s * .85) * (1 + smear), sy = (1 + s) * (1 - smear * .6);

      ctx.save();
      ctx.translate(cx, cy); ctx.scale(zoom, zoom); ctx.rotate(lean); ctx.translate(-cx, -cy);
      // aura: cool blue; pulses warm amber while waiting for the user, reddens with heat
      const pulse = .5 + .5 * Math.sin(p.T * 2.4);
      const ar = Math.round(185 + 70 * waitK), ag = Math.round(200 - 20 * waitK), ab = Math.round(255 - 140 * waitK);
      const aa = (.11 + waitK * .1 * pulse) * (1 - .5 * sleepK);
      softEllipse(cx, cy + R * ch.aura.dy, R * ch.aura.r, R * ch.aura.r, 0, [[0, `rgba(${ar},${ag},${ab},${aa})`], [.55, `rgba(${ar},${ag},${ab},${aa * .36})`], [1, `rgba(${ar},${ag},${ab},0)`]]);

      // thinking: the space around the head lights up softly
      const tv = clamp(p.thinkVis.x, 0, 1);
      if (tv > .02) {
        const pl = .75 + .25 * Math.sin(p.T * 1.4);
        softEllipse(cx, cy, R * 1.95, R * 1.95, 0, [[0, 'rgba(150,140,255,0)'], [.42, `rgba(150,140,255,${.09 * tv * pl})`], [.62, `rgba(120,190,255,${.06 * tv})`], [1, 'rgba(120,190,255,0)']]);
      }
      drawRings(cx, cy, false);                       // back halves of the rings, behind the head
      ch.draw({
        ctx, p, R, cx, cy, s, sx, sy, heat,
        yaw: p.lookX.x * .5 + p.spinB.x, pitch: p.lookY.x * .36,           // where the face points
        eyes: p.eyes.map(e => ({ yaw: e.yaw.x, dy: e.dy.x })),             // each eye, with its own lag (left, right)
        hyaw: p.headX.x * .5 + p.spinB.x, hpitch: p.headY.x * .36,         // rest of the face (muzzle, ears)
        closure: Math.max(blinkClosure(), sleepK, offK, crashK * .75),
        squint: clamp(p.squint.x, 0, 1.3),              // 0 = idle eyes, 1 = reading squint
        wide: clamp(p.wide.x, 0, 1.2),                  // pondering: eyes a touch taller
        softEllipse, proj, whiteFur, bodyShading,
      });
      drawRings(cx, cy, true);                        // ... front halves over it
      drawAbsorb(cx, cy);
      drawHud(cx, cy);                                // reading strip in front of the eyes, over everything
      ctx.restore();

      drawFx(cx, cy, 0, 0, 'z');
      drawFx(cx, cy, 0, 0, 'spark');
      drawEmbers(true);                               // embers that have flown past the pet, towards us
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
    p.api = { update, draw, pickGaze, startBlink, startAction, rings: RINGS };
    window.pet = p;
    return p;
  }

  window.CyberPet = { start, util: { W, H, TAU, rand, clamp, easeIn, easeOut, easeInOut, S, spring } };
})();
