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
      breathPh: 0, knocks: [], fx: [], nextSweat: 0, nextZ: 0, celebrateQueued: 0,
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
      if (!force && m.attention === 'thinking' && m.power === 'on' && r < .8) { // looks up and aside, "inside"
        const side = Math.random() < .5 ? -1 : 1;
        nx = side * rand(.35, .7); ny = rand(-.6, -.32); hold = rand(1.4, 3.2);
        p.gaze = { x: nx, y: ny }; p.nextGaze = p.T + hold; return;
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

    function startBlink(type) {
      const b = p.blinks;
      if (b.length && p.T - b[b.length - 1].t0 < .35) return;
      b.push({ t0: p.T, type });
      p.nextBlink = p.T + rand(2.4, 5.8);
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
      if (T > p.nextMicro) { p.micro = { x: rand(-.035, .035), y: rand(-.025, .025) }; p.nextMicro = T + rand(.35, .9); }
      const m = p.mood, on = m.power === 'on';
      if (T > p.nextBlink && !p.spin.on && on) { const r = Math.random(); startBlink(r < .72 ? 'quick' : r < .88 ? 'double' : 'sleepy'); }
      // random boosts / spins only when calm; a queued celebration goes first
      if (act.phase === 'idle' && on && p.celebrateQueued) { startAction(true); p.celebrateQueued = 0; }
      if (T > p.nextAction && act.phase === 'idle') {
        if (on && m.attention === 'idle' && m.heat < .6) startAction(Math.random() < .4); else p.nextAction = T + rand(5, 9);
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
          p.lift.v -= 470 * (1 - .45 * heat);         // a hot pet jumps lower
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
      const period = (3.9 - 1.7 * heat) * (1 - sleepK) + 6 * sleepK;
      p.breathPh = (p.breathPh + dt / period) % 1;
      const ph = p.breathPh;
      const br = ph < .42 ? easeInOut(ph / .42) : 1 - easeInOut((ph - .42) / .58);
      const breath = (br - .5) * ch.breath * (1 + .9 * heat) * (1 + .5 * sleepK);

      // hover: slow, non-repeating drift (sum of incommensurate sines); calmer asleep, lower when asleep / off
      const calm = 1 - .6 * sleepK;
      let hx = (16 * Math.sin(T * .29) + 6 * Math.sin(T * .71 + 1.3)) * calm;
      const hy = (9 * Math.sin(T * TAU / 4.8) + 3 * Math.sin(T * TAU / 2.3 + .7)) * calm + 40 * sleepK + 30 * offK - 10 * waitK;
      if (heat > .85) hx += Math.sin(T * 47) * 2.2 * (heat - .85) / .15;     // trembles when overheating
      if (p.crashK.x > .05) hx += rand(-7, 7) * p.crashK.x;                    // glitch shake

      const liftAcc = 34 * (liftTarget - p.lift.x) - 4.6 * p.lift.v;
      spring(p.lift, liftTarget, 34, 4.6, dt);
      const px = p.x, py = p.y;
      p.x = CX + hx; p.y = CY + hy + p.lift.x;
      if (dt > 0) { p.velX = (p.x - px) / dt; p.velY = (p.y - py) / dt; }
      const sVel = clamp(-p.velY * ch.stretch.k, ch.stretch.min, ch.stretch.max);   // vertical speed stretches the body

      spring(p.lookX, p.gaze.x + p.micro.x, 520, 40, dt);
      spring(p.lookY, gy + p.micro.y, 520, 40, dt);
      const sway = Math.sin(T * .55) * .05 + Math.sin(T * .23 + 1) * .03;
      spring(p.headX, p.gaze.x * .9 + sway, 50, 10.5, dt);   // the head ends up where the eyes are, only lags
      spring(p.headY, gy * .85, 50, 10.5, dt);
      spring(p.squash, breath + sExtra + sVel, 230, 7.5, dt);
      spring(p.zoom, 1 + .1 * waitK - .15 * offK, 120, 14, dt);
      updateFx(dt, heat, sleepK);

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
        spring(e.yaw, faceYaw, c.k, c.d, dt);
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

    // ---------- effects: sweat, celebration sparkles, sleep bubbles ----------
    function burst(n) {
      for (let i = 0; i < n; i++) {
        const a = rand(0, TAU), v = rand(170, 330);
        p.fx.push({ kind: 'spark', x: p.x + Math.cos(a) * R * .9, y: p.y + Math.sin(a) * R * .9, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60, t: 0, life: rand(.8, 1.3), r: rand(2.5, 5) });
      }
    }
    function updateFx(dt, heat, sleepK) {
      if (heat > .3 && p.T > p.nextSweat) {                    // drops appear on the upper sides and slide down
        const side = Math.random() < .5 ? -1 : 1;
        p.fx.push({ kind: 'sweat', side, u: side > 0 ? rand(-1.25, -.55) : Math.PI - rand(-1.25, -.55), t: 0, life: 9, fall: false, r: rand(3.5, 5.5) });
        p.nextSweat = p.T + rand(.6, 1.4) / ((heat - .3) * 3);
      }
      if (sleepK > .7 && p.T > p.nextZ) {
        p.fx.push({ kind: 'z', x: p.x + R * .55, y: p.y - R * .75, t: 0, life: 3.2, r: rand(4, 7), ph: rand(0, TAU) });
        p.nextZ = p.T + rand(1.1, 1.8);
      }
      for (const f of p.fx) {
        f.t += dt;
        if (f.kind === 'spark') { f.vx *= Math.exp(-2.6 * dt); f.vy = f.vy * Math.exp(-2.6 * dt) + 90 * dt; f.x += f.vx * dt; f.y += f.vy * dt; }
        else if (f.kind === 'z') { f.y -= 22 * dt; f.x += Math.sin(p.T * 1.7 + f.ph) * 8 * dt; }
        else if (f.kind === 'sweat') {
          if (!f.fall) {
            f.u += (f.side > 0 ? 1 : -1) * dt * (.35 + f.t * .5);          // slides along the body, speeding up
            const lim = f.side > 0 ? .75 : Math.PI - .75;
            if (f.side > 0 ? f.u > lim : f.u < lim) { f.fall = true; f.x = p.x + Math.cos(f.u) * R; f.y = p.y + Math.sin(f.u) * R; f.vx = f.side * 25; f.vy = 60; f.ft = 0; }
          } else { f.ft += dt; f.vy += 700 * dt; f.x += f.vx * dt; f.y += f.vy * dt; if (f.ft > .7) f.t = f.life; }
        }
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
        } else if (kind === 'sweat') {
          let x, y, a = 1;
          if (!f.fall) { x = cx + Math.cos(f.u) * rx * .97; y = cy + Math.sin(f.u) * ry * .97; }
          else { x = f.x; y = f.y; a = 1 - f.ft / .7; }
          const r = f.r;
          ctx.save(); ctx.translate(x, y); ctx.globalAlpha = a;
          ctx.beginPath(); ctx.moveTo(0, -r * 1.7);
          ctx.bezierCurveTo(r * .9, -r * .2, r, r, 0, r); ctx.bezierCurveTo(-r, r, -r * .9, -r * .2, 0, -r * 1.7);
          const g = ctx.createLinearGradient(0, -r * 1.7, 0, r);
          g.addColorStop(0, 'rgba(190,225,255,.75)'); g.addColorStop(1, 'rgba(120,180,255,.9)');
          ctx.fillStyle = g; ctx.fill();
          ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.beginPath(); ctx.arc(-r * .3, -r * .1, r * .25, 0, TAU); ctx.fill();
          ctx.restore();
        }
      }
    }
    // "thoughts": small lights orbiting the head, one per thinking agent (max 5)
    function drawThoughts(cx, cy, front) {
      const vis = p.thinkVis.x;
      if (vis < .02) return;
      const n = Math.max(1, Math.min(5, p.mood.thinkCount || 1));
      for (let i = 0; i < n; i++) {
        const a = p.T * 1.15 + i * TAU / n;
        const z = Math.sin(a);
        if ((z >= 0) !== front) continue;
        const x = cx + Math.cos(a) * R * 1.3, y = cy - R * .62 + z * R * .22;
        const s = (4 + 2 * z) * (.6 + .4 * vis), al = vis * (.55 + .35 * z);
        softEllipse(x, y, s * 3.2, s * 3.2, 0, [[0, `rgba(150,215,255,${.85 * al})`], [.25, `rgba(130,200,255,${.4 * al})`], [1, 'rgba(130,200,255,0)']]);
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
      const lean = p.headX.x * .035 + clamp(p.velX * .006, -.08, .08) + clamp(p.spinB.v * .008, -.14, .14);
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
      const ar = Math.round(185 + 70 * Math.max(waitK, heat)), ag = Math.round(200 - 20 * waitK - 80 * heat), ab = Math.round(255 - 140 * waitK - 130 * heat);
      const aa = (.11 + waitK * .1 * pulse + heat * .05) * (1 - .5 * sleepK);
      softEllipse(cx, cy + R * ch.aura.dy, R * ch.aura.r, R * ch.aura.r, 0, [[0, `rgba(${ar},${ag},${ab},${aa})`], [.55, `rgba(${ar},${ag},${ab},${aa * .36})`], [1, `rgba(${ar},${ag},${ab},0)`]]);

      drawThoughts(cx, cy, false);                    // thoughts passing behind the head
      ch.draw({
        ctx, p, R, cx, cy, s, sx, sy, heat,
        yaw: p.lookX.x * .5 + p.spinB.x, pitch: p.lookY.x * .36,           // where the face points
        eyes: p.eyes.map(e => ({ yaw: e.yaw.x, dy: e.dy.x })),             // each eye, with its own lag (left, right)
        hyaw: p.headX.x * .5 + p.spinB.x, hpitch: p.headY.x * .36,         // rest of the face (muzzle, ears)
        closure: Math.max(blinkClosure(), sleepK, offK, crashK * .75),
        softEllipse, proj, whiteFur, bodyShading,
      });
      drawFx(cx, cy, R * sx, R * sy, 'sweat');
      drawThoughts(cx, cy, true);                     // ... and in front of it
      ctx.restore();

      drawFx(cx, cy, 0, 0, 'z');
      drawFx(cx, cy, 0, 0, 'spark');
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
    p.api = { update, draw, pickGaze, startBlink, startAction };
    window.pet = p;
    return p;
  }

  window.CyberPet = { start, util: { W, H, TAU, rand, clamp, easeIn, easeOut, easeInOut, S, spring } };
})();
