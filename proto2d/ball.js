// Character: white jelly ball with capsule eyes. Only the look lives here; behaviour is in engine.js.
// Used by ball.html (idle preview) and sim.html (simulator).
"use strict";
const { TAU } = CyberPet.util;
// tiny sparkles inside each eye: [x, y] in eye half-sizes, radius in half-widths, peak opacity
const SPARKLES = [[-.25, -.52, .26, .75], [.22, -.28, .14, .5], [-.08, .3, .11, .35]];

window.BallPet = {
  R: 185, CY: 298,                     // sized for the 7" screen (was 150)

  draw(g) {
    const { ctx, R, cx, cy, s, sx, sy, pitch, closure, softEllipse, proj } = g;
    const rx = R * sx, ry = R * sy;

    ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, TAU);
    ctx.save();
    ctx.clip();
    ctx.fillStyle = g.whiteFur(cx, cy, rx, ry, R * 1.45);
    ctx.fillRect(cx - rx - 4, cy - ry - 4, rx * 2 + 8, ry * 2 + 8);
    // PC load: warm orange light from the core. Grows with load; near the maximum almost the whole ball glows.
    // Drawn under the shading, so the ball keeps its volume; a hot pale centre, orange towards the rim.
    const heat = g.heat || 0;
    if (heat > .01) {
      const fl = .95 + .03 * Math.sin(g.p.T * 2.3) + .02 * Math.sin(g.p.T * 5.1);   // barely alive, no flicker
      const ox = cx + rx * .04, oy = cy + ry * .1, r = R * (.35 + 1.05 * Math.pow(heat, .8));
      const a = Math.min(1, heat * 1.15) * fl;
      softEllipse(ox, oy, r * sx, r * sy, 0, [[0, `rgba(255,214,150,${.9 * a})`], [.3, `rgba(255,158,72,${.82 * a})`],
        [.65, `rgba(250,118,48,${.55 * a})`], [1, 'rgba(240,100,40,0)']]);
      softEllipse(ox, oy, r * .35 * sx, r * .35 * sy, 0, [[0, `rgba(255,246,220,${.55 * a})`], [1, 'rgba(255,230,180,0)']]);
    }
    g.bodyShading(cx, cy, rx, ry);

    // capsule (pill) eyes: straight sides, fully round ends
    const open = 1 - closure;
    for (const side of [-1, 1]) {
      const eye = g.eyes[side < 0 ? 0 : 1];          // each eye has its own lag (overlap)
      const yaw = eye.yaw;
      const p = proj(side * .3, 0, yaw, pitch, cx, cy, rx, ry);
      if (p.z <= 0 || p.fx < .03) continue;
      const k = R / 150;                             // eye sizes were tuned at R = 150
      const ew = 13 * k * p.fx;                       // half-width
      const eh = 31 * k * p.fy * (1 + s * 1.3) * (1 + .1 * (g.wide || 0));   // half-height (taller when pondering)
      const ery = Math.max(eh * open, 3 * k);
      const oy = -(eh - ery);                         // the lid comes down from the top, the bottom stays
      ctx.save();
      ctx.translate(p.x, p.y - oy + eye.dy);
      if (g.squint > .01) {                           // squint: upper lid comes down, lower lid rises in a soft curve
        const sq = g.squint, x0 = -ew - 3, x1 = ew + 3;
        const top = oy - eh + 2 * eh * .3 * sq, bot = oy + eh - 2 * eh * .18 * sq;
        const slope = -side * .05 * sq;               // inner corner a touch lower: focused, not bored (more reads angry)
        ctx.beginPath();
        ctx.moveTo(x0, top + slope * x0); ctx.lineTo(x1, top + slope * x1);
        ctx.lineTo(x1, bot); ctx.quadraticCurveTo(0, bot - eh * .38 * sq, x0, bot);
        ctx.closePath(); ctx.clip();
      }
      ctx.beginPath(); ctx.roundRect(-ew, -ery, ew * 2, ery * 2, Math.min(ew, ery));
      const eg = ctx.createLinearGradient(0, oy - eh, 0, oy + eh);
      eg.addColorStop(0, '#2b3150'); eg.addColorStop(.6, '#141729'); eg.addColorStop(1, '#0a0c18');
      ctx.fillStyle = eg; ctx.fill();
      if (open > .3) {
        ctx.clip();
        // a few tiny soft sparkles instead of a big highlight; they twinkle very slowly
        const shift = -Math.sin(yaw) * 2.5;
        for (const [k, [x, y, r, a]] of SPARKLES.entries()) {
          const tw = .75 + .25 * Math.sin(g.p.T * (1.1 + k * .37) + k * 2.1 + side);
          softEllipse(shift + ew * x, oy + eh * y, ew * r, ew * r, 0,
            [[0, `rgba(235,242,255,${a * tw})`], [.45, `rgba(220,232,255,${a * tw * .45})`], [1, 'rgba(220,232,255,0)']]);
        }
        softEllipse(0, oy + eh * .82, ew * .75, eh * .16, 0, [[0, 'rgba(120,150,255,.28)'], [1, 'rgba(120,150,255,0)']]);
      }
      ctx.restore();
    }

    // specular highlight (fixed to the light, not to the face)
    softEllipse(cx - rx * .42, cy - ry * .56, rx * .3, ry * .17, -.55, [[0, 'rgba(255,255,255,.95)'], [.5, 'rgba(255,255,255,.45)'], [1, 'rgba(255,255,255,0)']]);
    softEllipse(cx - rx * .5, cy - ry * .6, rx * .07, ry * .045, -.55, [[0, 'rgba(255,255,255,1)'], [1, 'rgba(255,255,255,0)']]);
    ctx.restore();
  },
};
