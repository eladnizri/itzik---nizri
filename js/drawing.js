// Engineering drawing (vector PDF) -> views, features and dimension texts -> suggested part.
// No DOM. All paper coordinates are millimetres on the sheet, Y up.
//
// The idea: strokes of one pen that share endpoints form a view's outline. Dimension lines
// use another pen or leave a gap, so they fall away by themselves. Lengths measured on the
// outline are then replaced by the number actually written on the drawing when one matches;
// anything without a matching number stays marked as "measured" for the user to check.
import { newPart, addFlange, sample, bounds, inside } from "./part.js";

const MM = 25.4 / 72, TOL = 0.06;
const hyp = Math.hypot, near = (a, b, t) => Math.abs(a - b) <= t;

/* ---------- reading the page ---------- */
export function readPage(mupdf, bytes, pageNo = 0) {
  const doc = mupdf.Document.openDocument(bytes, "application/pdf"), page = doc.loadPage(pageNo);
  const [bx, by, bX, bY] = page.getBounds(), w = (bX - bx) * MM, h = (bY - by) * MM;
  const pens = new Map();
  const dev = new mupdf.Device({
    strokePath(path, stroke, c, _cs, col) {
      const width = stroke.getLineWidth() * Math.sqrt(Math.abs(c[0] * c[3] - c[1] * c[2])) * MM;
      const key = Array.from(col, (v) => v.toFixed(2)).join() + "|" + width.toFixed(2);
      if (!pens.has(key)) pens.set(key, []);
      const segs = pens.get(key), T = (x, y) => [((c[0] * x + c[2] * y + c[4]) - bx) * MM, h - ((c[1] * x + c[3] * y + c[5]) - by) * MM];
      let cur, start;
      const line = (p) => { segs.push([cur[0], cur[1], p[0], p[1]]); cur = p; };
      path.walk({
        moveTo(x, y) { cur = start = T(x, y); },
        lineTo(x, y) { line(T(x, y)); },
        curveTo(a, b, d, e, x, y) {
          const p0 = cur, p1 = T(a, b), p2 = T(d, e), p3 = T(x, y);
          const n = Math.min(48, Math.max(6, Math.ceil((hyp(p1[0] - p0[0], p1[1] - p0[1]) + hyp(p2[0] - p1[0], p2[1] - p1[1]) + hyp(p3[0] - p2[0], p3[1] - p2[1])) / 0.5)));
          for (let i = 1; i <= n; i++) {
            const t = i / n, m = 1 - t, k = [m * m * m, 3 * m * m * t, 3 * m * t * t, t * t * t];
            line([0, 1].map((j) => k[0] * p0[j] + k[1] * p1[j] + k[2] * p2[j] + k[3] * p3[j]));
          }
        },
        closePath() { if (cur && start) line(start); },
      });
    },
  });
  page.run(dev, mupdf.Matrix.identity); dev.close();
  const texts = [];
  for (const b of JSON.parse(page.toStructuredText("preserve-whitespace").asJSON()).blocks)
    for (const l of b.lines || []) if (l.text.trim()) texts.push({ str: l.text.trim(), x: (l.bbox.x - bx) * MM, y: h - (l.bbox.y - by + l.bbox.h) * MM, w: l.bbox.w * MM, h: l.bbox.h * MM });
  const s = Math.min(3, 3200 / (Math.max(w, h) / MM));
  const png = page.toPixmap(mupdf.Matrix.scale(s, s), mupdf.ColorSpace.DeviceRGB, false).asPNG();
  return { w, h, pages: doc.countPages(), pens: [...pens.values()], texts, png };
}

// "2X 42.5", "R6.50", "Ø8.25 ±0.10", "R5 TYPX2" -> {value, kind}. Anything else is not a dimension.
export function parseDim(str) {
  const m = /^(?:\(?\d+\s*[xX×]\s*)?\(?\s*([RØ⌀∅ΦφnM]|SR)?\s*(\d+(?:[.,]\d+)?)\s*(?:mm)?\s*°?\)?\s*(?:±.*|\+.*|TYP.*|THRU.*|THK.*|[xX×]\s*\d+)?$/i.exec(str.trim());
  if (!m) return null;
  const c = (m[1] || "").toUpperCase();
  return { value: parseFloat(m[2].replace(",", ".")), kind: c.endsWith("R") ? "r" : c === "M" ? "m" : c ? "d" : "" };
}

/* ---------- strokes -> closed outlines ---------- */
function outlines(segs, split) {
  if (split) segs = splitTees(segs);
  const pts = [], grid = new Map(), key = (i, j) => i + "," + j;
  const node = (x, y) => {
    const i = Math.floor(x / TOL), j = Math.floor(y / TOL);
    let best = -1, bd = TOL;
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const k of grid.get(key(i + a, j + b)) || []) {
      const d = hyp(pts[k].x - x, pts[k].y - y); if (d < bd) { bd = d; best = k; }
    }
    if (best >= 0) return best;
    const c = key(i, j); grid.has(c) ? grid.get(c).push(pts.length) : grid.set(c, [pts.length]);
    pts.push({ x, y, to: new Set() }); return pts.length - 1;
  };
  for (const [a, b, c, d] of segs) { const p = node(a, b), q = node(c, d); if (p !== q) { pts[p].to.add(q); pts[q].to.add(p); } }
  // Prune dangling ends, then trace the outer boundary of every connected piece.
  const dead = pts.map((_, i) => i).filter((i) => pts[i].to.size === 1);
  while (dead.length) { const i = dead.pop(); for (const j of pts[i].to) { pts[j].to.delete(i); if (pts[j].to.size === 1) dead.push(j); } pts[i].to.clear(); }
  const seen = new Uint8Array(pts.length), res = [];
  for (let s = 0; s < pts.length; s++) {
    if (seen[s] || pts[s].to.size < 2) continue;
    const comp = [s]; seen[s] = 1;
    for (let i = 0; i < comp.length; i++) for (const j of pts[comp[i]].to) if (!seen[j]) { seen[j] = 1; comp.push(j); }
    if (comp.length < 3) continue;
    const start = comp.reduce((m, i) => (pts[i].y < pts[m].y || (pts[i].y === pts[m].y && pts[i].x < pts[m].x) ? i : m));
    const loop = []; let cur = start, dir = -Math.PI / 2 + 1e-9, prev = -1, first = -1;
    for (let guard = 0; guard < comp.length * 4; guard++) {
      let pick = -1, bt = Infinity;
      for (const j of pts[cur].to) {
        if (j === prev && pts[cur].to.size > 1) continue;
        let a = Math.atan2(pts[j].y - pts[cur].y, pts[j].x - pts[cur].x) - dir;
        a = Math.atan2(Math.sin(a), Math.cos(a));
        if (prev < 0) a = (Math.atan2(pts[j].y - pts[cur].y, pts[j].x - pts[cur].x) + 2 * Math.PI) % (2 * Math.PI);
        if (a < bt) { bt = a; pick = j; }
      }
      if (cur === start && pick === first) break;
      if (first < 0) first = pick;
      loop.push([pts[cur].x, pts[cur].y]);
      dir = Math.atan2(pts[pick].y - pts[cur].y, pts[pick].x - pts[cur].x); prev = cur; cur = pick;
    }
    const edges = []; for (const i of comp) for (const j of pts[i].to) if (i < j) edges.push([pts[i].x, pts[i].y, pts[j].x, pts[j].y]);
    res.push({ loop, edges });
  }
  return res;
}
function splitTees(segs) { // cut a line wherever another line's end lands on it
  if (segs.length > 6000) return segs;
  const ends = segs.flatMap(([a, b, c, d]) => [[a, b], [c, d]]);
  return segs.flatMap((s) => {
    const [a, b, c, d] = s, L = hyp(c - a, d - b); if (L < 0.5) return [s];
    const ts = [0, 1];
    for (const [x, y] of ends) { const t = ((x - a) * (c - a) + (y - b) * (d - b)) / (L * L); if (t * L > TOL && (1 - t) * L > TOL && Math.abs((x - a) * (d - b) - (y - b) * (c - a)) / L < TOL) ts.push(t); }
    ts.sort((p, q) => p - q);
    return ts.slice(1).map((t, i) => [a + (c - a) * ts[i], b + (d - b) * ts[i], a + (c - a) * t, b + (d - b) * t]);
  });
}

/* ---------- polyline -> exact lines and arcs ---------- */
function circleFit(P) { // Kåsa least squares about the centroid
  let mx = 0, my = 0; for (const [x, y] of P) { mx += x; my += y; } mx /= P.length; my /= P.length;
  let a = 0, b = 0, c = 0, d = 0, e = 0;
  for (const [X, Y] of P) { const x = X - mx, y = Y - my, z = x * x + y * y; a += x * x; b += x * y; c += y * y; d += x * z; e += y * z; }
  const D = 2 * (a * c - b * b); if (Math.abs(D) < 1e-9) return null;
  const u = (d * c - e * b) / D, v = (e * a - d * b) / D;
  return { x: mx + u, y: my + v, r: Math.sqrt(u * u + v * v + (a + c) / P.length) };
}
// A run is an arc only if its points sit on the circle AND its chords are alike: a long
// straight side followed by a few arc points also "fits" some huge circle.
const onCircle = (P, f, tol) => {
  const L = P.slice(1).map((q, i) => hyp(q[0] - P[i][0], q[1] - P[i][1])), med = [...L].sort((a, b) => a - b)[L.length >> 1];
  return L.every((l) => l < 2.6 * med && l < 0.7 * f.r) && P.every(([x, y]) => Math.abs(hyp(x - f.x, y - f.y) - f.r) <= tol);
};
export function fitArcs(P, tol = 0.045) {
  P = [...P];
  for (let i = 0; i < P.length && P.length > 3;) { // straight sides are often drawn in many pieces
    const p = P[(i + P.length - 1) % P.length], v = P[i], w = P[(i + 1) % P.length], L = hyp(w[0] - p[0], w[1] - p[1]);
    if (Math.abs((v[0] - p[0]) * (w[1] - p[1]) - (v[1] - p[1]) * (w[0] - p[0])) / L < 0.004 && (v[0] - p[0]) * (w[0] - v[0]) + (v[1] - p[1]) * (w[1] - v[1]) > 0) P.splice(i, 1); else i++;
  }
  const n = P.length, all = n >= 8 && circleFit(P);
  if (all && onCircle([...P, P[0]], all, tol)) return { circle: all };
  const at = (i) => P[(i + n) % n], len = (i) => hyp(at(i + 1)[0] - at(i)[0], at(i + 1)[1] - at(i)[1]);
  let s = 0; for (let i = 1; i < n; i++) if (len(i) > len(s)) s = i;      // the longest side is surely straight
  const vs = [];
  for (let i = 0; i < n;) {
    let best = 0, fit = null;
    for (let j = 3; i + j <= n; j++) {
      const run = Array.from({ length: j + 1 }, (_, k) => at(s + i + k)), f = circleFit(run);
      if (!f || f.r > 2000 || !onCircle(run, f, tol)) { if (j > 5) break; continue; }
      best = j; fit = f;
    }
    let b = 0;
    if (best) {
      let sw = 0; for (let k = 0; k < best; k++) { const [p, q] = [at(s + i + k), at(s + i + k + 1)]; sw += Math.atan2((p[0] - fit.x) * (q[1] - fit.y) - (p[1] - fit.y) * (q[0] - fit.x), (p[0] - fit.x) * (q[0] - fit.x) + (p[1] - fit.y) * (q[1] - fit.y)); }
      if (Math.abs(sw) > 0.25) b = Math.tan(sw / 4); else best = 0;
    }
    const [x, y] = at(s + i); vs.push({ x, y, b, r: b ? fit.r : 0 });
    i += best || 1;
  }
  // Join straight pieces that continue each other.
  for (let i = 0; i < vs.length && vs.length > 3;) {
    const p = vs[(i + vs.length - 1) % vs.length], v = vs[i], w = vs[(i + 1) % vs.length], L = hyp(w.x - p.x, w.y - p.y);
    if (!p.b && !v.b && Math.abs((v.x - p.x) * (w.y - p.y) - (v.y - p.y) * (w.x - p.x)) / L < TOL && (v.x - p.x) * (w.x - v.x) + (v.y - p.y) * (w.y - v.y) > 0) vs.splice(i, 1); else i++;
  }
  return { verts: vs };
}

/* ---------- page -> views and features ---------- */
export function findViews(page) {
  let shapes = [];
  for (const segs of page.pens) {
    let o = outlines(segs, false);
    if (!o.some((s) => { const b = bounds(s.loop); return b.x1 - b.x0 > 10 && b.y1 - b.y0 > 5; })) o = outlines(segs, true);
    for (const s of o) {
      const b = bounds(s.loop), W = b.x1 - b.x0, H = b.y1 - b.y0;
      if (Math.max(W, H) < 0.8 || W > page.w * 0.8 || H > page.h * 0.8) continue;
      shapes.push({ ...s, b, W, H, area: Math.abs(areaOf(s.loop)), ...fitArcs(s.loop) });
    }
  }
  shapes = shapes.filter((s) => s.area > 0.2).sort((a, b) => b.area - a.area);
  shapes = shapes.filter((s, i) => !shapes.slice(0, i).some((o) => near(o.b.x0, s.b.x0, 0.15) && near(o.b.x1, s.b.x1, 0.15) && near(o.b.y0, s.b.y0, 0.15) && near(o.b.y1, s.b.y1, 0.15) && near(o.area, s.area, 0.05 * s.area)));
  const words = page.texts.filter((t) => /[A-Za-z֐-׿]{3,}/.test(t.str));
  const views = [];
  for (const s of shapes) {
    const c = s.loop[0], host = views.filter((v) => !v.table && s.b.x0 > v.b.x0 - 0.1 && s.b.x1 < v.b.x1 + 0.1 && s.b.y0 > v.b.y0 - 0.1 && s.b.y1 < v.b.y1 + 0.1 && inside(c, v.loop)).at(-1);
    if (host) { host.features.push(s); continue; }
    if (s.area < 25 || Math.max(s.W, s.H) < 6) continue;
    s.table = words.filter((t) => t.x > s.b.x0 && t.x + t.w < s.b.x1 && t.y > s.b.y0 && t.y + t.h < s.b.y1).length >= 2;
    s.features = []; views.push(s);
  }
  const real = views.filter((v) => !v.table);
  page.tables = views.filter((v) => v.table).map((v) => v.b);
  for (const v of real) {
    v.features.forEach((f) => { f.view = v; f.hole = asHole(f); });
    // Concentric circles are a countersink or a thread: the smaller one goes through.
    v.features = v.features.filter((f) => !(f.circle && v.features.some((o) => o !== f && o.circle && o.circle.r < f.circle.r && hyp(o.circle.x - f.circle.x, o.circle.y - f.circle.y) < 0.15)));
  }
  return real;
}
const areaOf = (P) => P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

// Feature outline -> hole description in paper mm. `sure` = a plain machined shape.
function asHole(f) {
  if (f.circle) return { kind: "round", x: f.circle.x, y: f.circle.y, d: 2 * f.circle.r, sure: true };
  const v = f.verts, cx = (f.b.x0 + f.b.x1) / 2, cy = (f.b.y0 + f.b.y1) / 2;
  const arcs = v.filter((p) => p.b), axis = (p, q) => Math.min(Math.abs(p.x - q.x), Math.abs(p.y - q.y)) < 0.08;
  const straight = v.map((p, i) => [p, v[(i + 1) % v.length]]).filter(([p]) => !p.b);
  if (v.length === 2 && arcs.length === 1 && Math.abs(arcs[0].b) > 1 && axis(...straight[0])) {
    const i = v.indexOf(arcs[0]), a = arcs[0], w = v[1 - i], r = a.r, k = (1 - a.b ** 2) / (4 * a.b);
    const x = (a.x + w.x) / 2 - (w.y - a.y) * k, y = (a.y + w.y) / 2 + (w.x - a.x) * k, mx = (a.x + w.x) / 2 - x, my = (a.y + w.y) / 2 - y;
    return { kind: "d", x, y, rad: r, flat: hyp(mx, my), side: Math.abs(mx) > Math.abs(my) ? (mx > 0 ? "x+" : "x-") : my > 0 ? "y+" : "y-", sure: true };
  }
  if (v.length === 4 && arcs.length === 2 && arcs.every((p) => near(Math.abs(p.b), 1, 0.06))) {
    const r = (arcs[0].r + arcs[1].r) / 2, [p, q] = straight[0], ang = Math.atan2(q.y - p.y, q.x - p.x) * 180 / Math.PI;
    return { kind: "slot", x: cx, y: cy, wid: 2 * r, len: hyp(q.x - p.x, q.y - p.y) + 2 * r, ang: Math.round(((ang + 180) % 180) * 10) / 10 % 180, sure: true };
  }
  const four = straight.length === 4 && straight.every(([p, q]) => axis(p, q)) && (arcs.length === 0 || (arcs.length === 4 && arcs.every((a) => near(a.r, arcs[0].r, 0.12))));
  if (four) return { kind: "rect", x: cx, y: cy, a: f.W, b: f.H, r: arcs.length ? arcs.reduce((s, a) => s + a.r, 0) / 4 : 0, sure: Math.min(f.W, f.H) >= 1.5 };
  return { kind: "free", x: cx, y: cy, verts: v.map((p) => ({ x: p.x - cx, y: p.y - cy, b: p.b })), sure: false };
}

/* ---------- bent profile: a strip of constant thickness ---------- */
function asProfile(v) {
  if (!v.verts) return null;
  const P = sample(v.verts), A = Math.abs(areaOf(P)), per = P.reduce((s, p, i) => s + hyp(P[(i + 1) % P.length][0] - p[0], P[(i + 1) % P.length][1] - p[1]), 0);
  const D = per * per / 16 - A; if (D < 0) return null;
  const t0 = per / 4 - Math.sqrt(D), n = v.verts.length;                 // A = t·L, per = 2L + 2t
  if (t0 * 5 > per / 2) return null;
  const E = v.verts.map((p, i) => { const q = v.verts[(i + 1) % n], L = hyp(q.x - p.x, q.y - p.y); return { i, p, q, L, d: [(q.x - p.x) / L, (q.y - p.y) / L], arc: p.b ? p.r : 0 }; });
  const lines = E.filter((e) => !e.arc), off = (e, x, y) => e.d[0] * (y - e.p.y) - e.d[1] * (x - e.p.x), along = (e, x, y) => e.d[0] * (x - e.p.x) + e.d[1] * (y - e.p.y);
  for (const e of lines) {
    e.mate = lines.filter((f) => f !== e && e.d[0] * f.d[0] + e.d[1] * f.d[1] < -0.9995).map((f) => {
      const a = Math.max(0, along(e, f.q.x, f.q.y)), b = Math.min(e.L, along(e, f.p.x, f.p.y)); return { f, gap: off(e, f.p.x, f.p.y), a, b };
    }).filter((m) => m.b - m.a > 0.2 && near(m.gap, t0, t0 * 0.12 + 0.05)).sort((x, y) => y.b - y.a - (x.b - x.a))[0];
  }
  const caps = lines.filter((e) => !e.mate && near(e.L, t0, t0 * 0.12 + 0.08));
  if (caps.length !== 2) return null;
  const legs = [];
  for (let k = caps[0].i + 1; k % n !== caps[1].i; k++) if (E[k % n].mate) legs.push(E[k % n]);
  if (!legs.length || legs.length * 2 !== lines.filter((e) => e.mate).length) return null;
  const t = legs.reduce((s, e) => s + e.mate.gap, 0) / legs.length;
  // Outline is CCW, so material is left of side one: the centre line sits t/2 to the left.
  const L = legs.map((e) => { const nrm = [-e.d[1], e.d[0]], o = [e.p.x + nrm[0] * t / 2, e.p.y + nrm[1] * t / 2]; return { d: e.d, nrm, o }; });
  const cross = (a, b) => a[0] * b[1] - a[1] * b[0], pt = (l, s) => [l.o[0] + l.d[0] * s, l.o[1] + l.d[1] * s];
  const proj = (l, e) => (e.p.x - l.o[0]) * l.d[0] + (e.p.y - l.o[1]) * l.d[1];
  L[0].s = pt(L[0], proj(L[0], caps[0])); L.at(-1).e = pt(L.at(-1), proj(L.at(-1), caps[1]));
  const bends = [];
  for (let i = 0; i + 1 < L.length; i++) {
    const a = L[i], b = L[i + 1], k = cross(a.d, b.d), dt = a.d[0] * b.d[0] + a.d[1] * b.d[1];
    if (Math.abs(k) < 0.02) return null;
    const s = cross([b.o[0] - a.o[0], b.o[1] - a.o[1]], b.d) / k; a.e = b.s = pt(a, s);
    bends.push({ angle: Math.atan2(Math.abs(k), dt) * 180 / Math.PI, dir: k > 0 ? "up" : "down" });
  }
  const arcs = E.filter((e) => e.arc).map((e) => e.arc).sort((a, b) => a - b);
  const R = arcs.length ? arcs[0] : null;
  L.forEach((l, i) => {
    const grow = (b) => { if (!b) return 0; const a = b.angle * Math.PI / 360; return t / 2 * Math.tan(a) + (b.angle > 90 ? (R + t) * (1 - Math.tan(a)) : 0); };
    const g0 = grow(bends[i - 1]), g1 = grow(bends[i]);
    l.s = [l.s[0] - l.d[0] * g0, l.s[1] - l.d[1] * g0]; l.e = [l.e[0] + l.d[0] * g1, l.e[1] + l.d[1] * g1];
    l.len = hyp(l.e[0] - l.s[0], l.e[1] - l.s[1]);
  });
  // Travel the other way when most bends point down, so a plain channel comes out folding up.
  if (bends.filter((b) => b.dir === "down").length * 2 > bends.length) {
    L.reverse().forEach((l) => { [l.s, l.e] = [l.e, l.s]; l.d = [-l.d[0], -l.d[1]]; });
    bends.reverse().forEach((b) => { b.dir = b.dir === "up" ? "down" : "up"; });
  }
  return { t, R, legs: L, bends };
}

/* ---------- views -> suggested part ---------- */
export function analyse(page, views, opt = {}) {
  // Zone labels along the sheet border and title-block entries are numbers too, but not dimensions.
  const M = 13, sheet = (x) => x.x < M || x.y < M || x.x + x.w > page.w - M || x.y + x.h > page.h - M || page.tables.some((b) => x.x > b.x0 && x.x < b.x1 && x.y > b.y0 && x.y < b.y1);
  const dims = page.texts.filter((x) => !sheet(x)).map((x) => ({ ...parseDim(x.str), box: x })).filter((d) => d.value > 0);
  const text = page.texts.map((x) => x.str).join("\n");
  const scale = opt.scale || findScale(views, dims, text);
  const firstAngle = opt.firstAngle ?? /EUROPE\s*PROJ|FIRST[\s-]*ANGLE|1ST[\s-]*ANGLE/i.test(text);

  // Measured length -> the number written on the drawing, if there is one.
  const read = (m, kind = "") => {
    const tol = Math.max(0.09, m * 0.0012), hit = dims.filter((d) => near(d.value, m, d.kind === "r" ? Math.max(tol, 0.2, m * 0.03) : tol) && (kind || !d.kind) && (d.kind === kind || !d.kind))
      .sort((a, b) => (b.kind === kind) - (a.kind === kind) || Math.abs(a.value - m) - Math.abs(b.value - m))[0];
    if (hit) return { v: hit.value, s: "text", box: hit.box };
    const r = Math.round(m * 10) / 10; return { v: near(m, r, 0.042) ? r : Math.round(m * 100) / 100, s: "measured" };
  };
  const put = (o, k, m, kind) => { const r = read(m, kind); o[k] = r.v; (o.src ??= {})[k] = { s: r.s, box: r.box }; return r; };

  let thick = /(\d+(?:[.,]\d+)?)\s*(?:MM)?\s*(?:THICK|THK)|(?:THICKNESS|THK\.?|עובי)\s*[:=]?\s*(\d+(?:[.,]\d+)?)/i.exec(text);
  const tText = thick && { v: parseFloat((thick[1] || thick[2]).replace(",", ".")), s: "text", box: page.texts.find((x) => x.str.includes(thick[0])) };
  for (const v of views) v.profile = asProfile(v);

  const importHole = (h, toUV, face) => { // paper hole -> face coordinates; toUV gives position, axes of the face on paper
    const o = { face, kind: h.kind, src: {} }, { u, v, du, dv } = toUV;
    const m = { u: ((h.x - u[0]) * du[0] + (h.y - u[1]) * du[1]) * scale, v: ((h.x - v[0]) * dv[0] + (h.y - v[1]) * dv[1]) * scale };
    put(o, "u", m.u); put(o, "v", m.v); Object.defineProperty(o, "raw", { value: m }); // not serialised
    const swap = Math.abs(du[0]) < 0.5;
    if (h.kind === "round") put(o, "d", h.d * scale, "d");
    if (h.kind === "slot") { put(o, "len", h.len * scale); put(o, "wid", h.wid * scale); const a = h.ang * Math.PI / 180, x = Math.cos(a), y = Math.sin(a); o.ang = Math.round((Math.atan2(x * dv[0] + y * dv[1], x * du[0] + y * du[1]) * 180 / Math.PI + 360) % 180 * 10) / 10; }
    if (h.kind === "rect") { put(o, "a", (swap ? h.b : h.a) * scale); put(o, "b", (swap ? h.a : h.b) * scale); h.r ? put(o, "r", h.r * scale, "r") : (o.r = 0); }
    if (h.kind === "d") { put(o, "rad", h.rad * scale, "r"); put(o, "flat", h.flat * scale); const s = { "x+": [1, 0], "x-": [-1, 0], "y+": [0, 1], "y-": [0, -1] }[h.side], a = s[0] * du[0] + s[1] * du[1], b = s[0] * dv[0] + s[1] * dv[1]; o.side = Math.abs(a) > 0.5 ? (a > 0 ? "u+" : "u-") : b > 0 ? "v+" : "v-"; }
    if (h.kind === "free") { const det = du[0] * dv[1] - du[1] * dv[0] < 0 ? -1 : 1; o.verts = h.verts.map((p) => ({ x: (p.x * du[0] + p.y * du[1]) * scale, y: (p.x * dv[0] + p.y * dv[1]) * scale, b: p.b * det })); }
    return o;
  };
  // Holes are dimensioned from an edge or from each other. Link every pair whose distance is
  // written on the drawing (best agreement first) and place the chain exactly; a chain that
  // reaches no edge is centred if it sits in the middle, otherwise its first hole stays "measured".
  const chain = (holes, k, ends) => {
    const nodes = [...ends.map((p) => ({ m: p, fixed: true })), ...holes.map((h) => ({ m: h.raw[k], h }))], links = [], plain = dims.filter((d) => !d.kind);
    nodes.forEach((a, i) => nodes.slice(i + 1).forEach((b) => {
      if (a.fixed && b.fixed) return; const g = b.m - a.m, w = Math.abs(g);
      if (w < 0.06 && !a.fixed) return links.push({ a, b, g: 0, c: 0 });
      const d = plain.filter((x) => near(x.value, w, 0.09)).sort((x, y) => Math.abs(x.value - w) - Math.abs(y.value - w))[0];
      if (d) links.push({ a, b, g: Math.sign(g) * d.value, c: Math.abs(d.value - w) + (a.fixed ? 0.001 : 0.012), d });
    }));
    const group = new Map(nodes.map((n) => [n, n.fixed ? nodes[0] : n])), tree = [];
    for (const l of links.sort((x, y) => x.c - y.c)) { const p = group.get(l.a), q = group.get(l.b); if (p === q) continue; for (const [n, g] of group) if (g === q || g === p) group.set(n, p === nodes[0] || q === nodes[0] ? nodes[0] : p); tree.push(l); }
    for (const root of new Set(group.values())) {
      const comp = nodes.filter((n) => group.get(n) === root), seen = new Map(root === nodes[0] ? comp.filter((n) => n.fixed).map((n) => [n, { p: n.m }]) : [[comp[0], { p: comp[0].m }]]);
      for (let more = true; more;) { more = false; for (const l of tree) for (const [x, y, s] of [[l.a, l.b, 1], [l.b, l.a, -1]]) if (seen.has(x) && !seen.has(y)) { seen.set(y, { p: seen.get(x).p + s * l.g, d: l.d || seen.get(x).d }); more = true; } }
      let shift = 0, centred = false;
      if (root !== nodes[0]) {
        const ps = [...seen.values()].map((s) => s.p), mid = (Math.min(...ps) + Math.max(...ps)) / 2, c = (ends[0] + ends[1]) / 2;
        centred = near(mid, c, 0.1); shift = centred ? c - mid : read(comp[0].m).v - comp[0].m;
      }
      const spread = comp.some((n) => seen.get(n).d);
      for (const n of comp) if (n.h) { const s = seen.get(n), any = s.d || (centred && spread && [...seen.values()].find((x) => x.d).d); n.h[k] = Math.round((s.p + shift) * 1000) / 1000; n.h.src[k] = any ? { s: "text", box: any.box } : { s: "measured" }; }
    }
  };
  const ctx = { dims, chain, scale, firstAngle, read, put, importHole, tText };

  const bent = views.filter((v) => v.profile?.bends.length).sort((a, b) => b.profile.bends.length - a.profile.bends.length || b.area - a.area)[0];
  const want = opt.view, prof = want ? (want.profile?.bends.length ? want : null) : bent;
  return { ...ctx, dims, ...(prof ? fromProfile(ctx, views, prof) : fromPlate(ctx, views, want)) };
}

// Radius of an outline's rounded bounding-box corner: on an edge view that is R + t.
function cornerRadius(v) {
  for (const p of v.verts || []) if (p.b > 0 && Math.abs(p.b - 0.414) < 0.04) {
    const i = v.verts.indexOf(p), q = v.verts[(i + 1) % v.verts.length], c = [(p.x + q.x) / 2, (p.y + q.y) / 2];
    if (Math.min(c[0] - v.b.x0, v.b.x1 - c[0]) < p.r && Math.min(c[1] - v.b.y0, v.b.y1 - c[1]) < p.r) return p.r;
  }
}

// Not on the drawing: a stand-in value the user has to replace or approve before exporting.
const guess = (o, k, v) => { o[k] = v; (o.src ??= {})[k] = { s: "missing" }; };

function findScale(views, dims, text) {
  const sizes = views.flatMap((v) => [v.W, v.H, ...v.features.filter((f) => f.circle).map((f) => 2 * f.circle.r)]).filter((s) => s > 2);
  const nums = [...new Set(dims.map((d) => d.value).filter((v) => v > 2))], score = (k) => sizes.filter((s) => nums.some((n) => near(n, s * k, Math.max(0.08, n * 0.001)))).length;
  const said = [...text.matchAll(/(\d+)\s*:\s*(\d+)/g)].map((m) => m[2] / m[1]).filter((k) => k >= 0.02 && k <= 100);
  let best = said[0] || 1, bs = score(best) + 0.6;
  for (const k of new Set([1, ...said, 2, 0.5, 5, 10, 0.2, 4, 2.5])) if (score(k) + 0.3 > bs) { best = k; bs = score(k) + 0.3; }
  // Nothing fits a standard scale (e.g. "fit to page" printing): let the numbers vote.
  if (score(best) < 2) for (const n of nums) for (const s of sizes) { const k = n / s; if (k > 0.05 && k < 50 && score(k) >= 3 && score(k) > bs) { best = k; bs = score(k); } }
  return best;
}

function fromProfile({ scale, firstAngle, put, read, importHole, chain, tText }, views, pv) {
  const pr = pv.profile, n = pr.legs.length, legs = pr.legs, mids = n > 2 ? [Math.floor((n - 1) / 2), Math.ceil((n - 1) / 2)] : [0, n - 1];
  const bi = legs[mids[0]].len >= legs[mids[1]].len ? mids[0] : mids[1];
  const part = newPart(0, 0, { src: {} }), base = part.faces[0], notes = [];
  put(part, "t", pr.t * scale); if (tText && near(tText.v, pr.t * scale, 0.15)) { part.t = tText.v; part.src.t = tText; }
  if (pr.R) put(part, "R", pr.R * scale, "r"); else guess(part, "R", part.t);
  // A length may be dimensioned outside or inside; keep whichever is written down.
  const length = (o, k, flag, m, nb) => { const a = read(m * scale), b = read(m * scale - nb * part.t); if (a.s !== "text" && b.s === "text") { put(o, k, m * scale - nb * part.t); o[flag] = true; } else put(o, k, m * scale); };
  length(base, "w", "wIn", legs[bi].len, (bi > 0) + (bi < n - 1));
  const face = legs.map(() => base);
  for (const [edge, step] of [["right", 1], ["left", -1]]) for (let i = bi + step, up = "base"; i >= 0 && i < n; i += step) {
    const b = pr.bends[step > 0 ? i - 1 : i], a = Math.round(b.angle * 2) / 2;
    const f = addFlange(part, up, up === "base" ? edge : "end", { angle: near(a, b.angle, 0.3) ? a : Math.round(b.angle * 10) / 10, dir: b.dir });
    length(f, "len", "inner", legs[i].len, 1 + (step > 0 ? i < n - 1 : i > 0)); face[i] = f; up = f.id;
  }
  // Views lined up with the profile show its legs face-on: they give the width and the holes.
  let width = null; const holes = [], used = new Set([pv]);
  for (const v of views) {
    if (v === pv || v.profile) continue;
    const ax = near(v.b.x0, pv.b.x0, 0.3) && near(v.b.x1, pv.b.x1, 0.3) ? 0 : near(v.b.y0, pv.b.y0, 0.3) && near(v.b.y1, pv.b.y1, 0.3) ? 1 : -1;
    if (ax < 0) continue;
    const lo = ax ? "x0" : "y0", hi = ax ? "x1" : "y1", w = v.b[hi] - v.b[lo];
    if (width && !near(width.m, w, 0.3)) continue;
    width ??= { m: w }; used.add(v);
    const after = v.b[lo] > pv.b[lo];                                           // above / right of the profile
    const front = after !== firstAngle ? v.b[lo] : v.b[hi], dv = ax ? [front === v.b[lo] ? 1 : -1, 0] : [0, front === v.b[lo] ? 1 : -1];
    const flat = legs.map((l, i) => ({ l, i, c: (l.s[1 - ax] + l.e[1 - ax]) / 2 })).filter((o) => Math.abs(o.l.d[ax]) > 0.999).sort((a, b) => (after !== firstAngle ? b.c - a.c : a.c - b.c)); // nearest to the viewer first
    for (const f of v.features) {
      if (!f.hole.sure) continue;
      const pos = ax ? f.hole.y : f.hole.x, hit = flat.find(({ l }) => pos > Math.min(l.s[ax], l.e[ax]) && pos < Math.max(l.s[ax], l.e[ax]));
      if (!hit) continue;
      const { l, i } = hit, from = i >= bi ? l.s : l.e, sg = (i >= bi ? 1 : -1) * Math.sign(l.d[ax]), du = ax ? [0, sg] : [sg, 0];
      const h = importHole(f.hole, { u: from, du, v: ax ? [front, 0] : [0, front], dv }, face[i].id);
      if (!holes.some((o) => o.face === h.face && o.kind === h.kind && near(o.u, h.u, 0.2) && near(o.v, h.v, 0.2))) holes.push(h);
    }
    // Rounded free ends: how much of the end edge is missing at each corner.
    for (const [i, l, end] of [[0, legs[0], legs[0].s], [n - 1, legs[n - 1], legs[n - 1].e]]) {
      if (Math.abs(l.d[ax]) < 0.999 || face[i] === base && n > 2) continue;
      const q = 1 - ax, on = v.edges.filter((e) => near(e[ax], end[ax], 0.03) && near(e[ax + 2], end[ax], 0.03)); if (!on.length) continue;
      const a = Math.min(...on.map((e) => Math.min(e[q], e[q + 2]))) - v.b[lo], b = v.b[hi] - Math.max(...on.map((e) => Math.max(e[q], e[q + 2])));
      if (near(a, b, 0.2) && a > 0.15 && !face[i].r) {
        put(face[i], "r", (a + b) / 2 * scale, "r");
        face[i].corner = v.edges.some((e) => near(hyp(e[2] - e[0], e[3] - e[1]), a * Math.SQRT2, 0.15) && near(Math.abs(e[2] - e[0]), a, 0.15)) ? "chamfer" : "round";
      }
    }
  }
  if (width) put(base, "h", width.m * scale); else guess(base, "h", 40);
  face.forEach((f, i) => { const hs = holes.filter((h) => h.face === f.id); if (hs.length) { chain(hs, "u", [0, Math.round(legs[i].len * scale * 100) / 100]); chain(hs, "v", [0, base.h]); } });
  part.holes = holes;
  const kind = { 2: "זווית", 3: "תעלה" }[n] && n === 3 && pr.bends[0].dir !== pr.bends[1].dir ? "פרופיל Z" : { 2: "זווית", 3: "תעלת U" }[n] || "פרופיל";
  return { part, view: pv, used: [...used], title: `${kind} עם ${n - 1 === 1 ? "כיפוף אחד" : `${n - 1} כיפופים`}`, notes };
}

function fromPlate({ scale, put, read, importHole, chain, tText }, views, want) {
  const notes = [], flat = views.filter((v) => !(v.profile && !v.profile.bends.length));
  const straightness = (v) => { if (!v.verts) return 1; let a = 0, s = 0; v.verts.forEach((p, i) => { const q = v.verts[(i + 1) % v.verts.length], L = hyp(q.x - p.x, q.y - p.y); if (p.b) return; s += L; if (Math.min(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) < 0.02 * L) a += L; }); return s ? a / s : 0.5; };
  const score = (v) => 2 * [v.W, v.H].filter((m) => read(m * scale).s === "text").length + Math.min(6, v.features.filter((f) => f.circle).length) + 3 * straightness(v) + v.area / 1e5;
  const v = want || [...flat].sort((a, b) => score(b) - score(a))[0];
  if (!v) return { part: null, notes: ["לא זיהיתי צורה סגורה בשרטוט"], used: [] };
  const part = newPart(0, 0, { src: {} }), base = part.faces[0];
  const strip = views.find((o) => o.profile && !o.profile.bends.length && o !== v);
  if (tText) { part.t = tText.v; part.src.t = tText; } else if (strip) put(part, "t", strip.profile.t * scale); else guess(part, "t", part.t);
  put(base, "w", v.W * scale); put(base, "h", v.H * scale);
  if (v.circle) { base.r = Math.min(base.w, base.h) / 2; base.src.r = { s: "measured" }; }
  else {
    const arcs = v.verts.filter((p) => p.b), n = v.verts.length, lines = n - arcs.length, axis = v.verts.every((p, i) => { const q = v.verts[(i + 1) % n]; return p.b || Math.min(Math.abs(q.x - p.x), Math.abs(q.y - p.y)) < 0.1; });
    if (axis && lines === 4 && (!arcs.length || (arcs.length === 4 && arcs.every((a) => a.b > 0 && near(a.r, arcs[0].r, 0.15) && near(a.b, Math.SQRT2 - 1, 0.03))))) {
      if (arcs.length) put(base, "r", arcs.reduce((s, a) => s + a.r, 0) / 4 * scale, "r");
    } else { // any other shape: keep the traced outline, corrected to the written size
      const fx = base.w / v.W, fy = base.h / v.H; base.outline = v.verts.map((p) => ({ x: (p.x - v.b.x0) * fx, y: (p.y - v.b.y0) * fy, b: p.b }));
    }
  }
  const at = { u: [v.b.x0, 0], du: [1, 0], v: [0, v.b.y0], dv: [0, 1] };
  part.holes = v.features.filter((f) => f.hole.sure).map((f) => importHole(f.hole, at, "base"));
  if (part.holes.length) { chain(part.holes, "u", [0, base.w]); chain(part.holes, "v", [0, base.h]); }
  const other = v.features.filter((f) => !f.hole.sure && Math.min(f.W, f.H) > 1).length;
  if (other) notes.push("יש במבט צורות שלא הוספתי (כיתוב או פתח לא רגיל). לפתח אמיתי: \"חור מהשרטוט\" ולחיצה עליו");

  // Other views as wide as this one but deeper than the sheet mean the plate has walls.
  const walls = {}, used = [v];
  if (!base.outline) for (const o of flat) {
    if (o === v || o.profile || straightness(o) < 0.8) continue;
    for (const [side, m, d] of [["x", o.W, o.H], ["x", o.H, o.W], ["y", o.W, o.H], ["y", o.H, o.W]]) if (!walls[side] && !used.includes(o) && near(m, side === "x" ? v.W : v.H, 0.2) && d * scale > 4 * (part.t || 1) && d * scale > 6) { walls[side] = { d, o, sideways: m === o.H }; used.push(o); }
  }
  if (walls.x && walls.y) {
    for (const [side, es] of [["x", ["bottom", "top"]], ["y", ["left", "right"]]]) for (const e of es) put(addFlange(part, "base", e), "len", walls[side].d * scale);
    part.relief = 2 * part.t;
    for (const side of ["x", "y"]) lips(walls[side], side);
    const R = Object.values(walls).map((w) => cornerRadius(w.o)).filter(Boolean).map((r) => r * scale - part.t).filter((r) => r > -0.05)[0];
    if (R !== undefined) put(part, "R", Math.max(R, 0), "r"); else guess(part, "R", part.t);
    notes.push("זו נראית קופסה. בדוק את גובה כל דופן, והוסף שפות ולשוניות אם יש");
    return { part, view: v, used, title: "קופסה", notes };
  }
  // A side view whose top is open in the middle shows return lips on the two walls seen edge-on,
  // and how high the wall between them is.
  function lips({ d, o, sideways }, side) {
    if (sideways || !o.verts) return; // shortcut: lips are only looked for in upright views
    const H = o.verts.map((p, i) => [p, o.verts[(i + 1) % o.verts.length]]).filter(([p, q]) => !p.b && near(p.y, q.y, 0.05)).map(([p, q]) => ({ y: p.y, x0: Math.min(p.x, q.x) - o.b.x0, x1: Math.max(p.x, q.x) - o.b.x0 }));
    for (const level of [o.b.y1, o.b.y0]) {
      const top = H.filter((e) => near(e.y, level, 0.05)).sort((a, b) => a.x0 - b.x0), mid = H.filter((e) => Math.abs(e.y - level) > part.t / scale * 0.8 && Math.abs(e.y - level) < d / 2 && e.x1 - e.x0 > o.W * 0.4).sort((a, b) => b.x1 - b.x0 - a.x1 + a.x0)[0];
      if (top.length !== 2 || !mid || top[0].x0 > o.W * 0.2 || top[1].x1 < o.W * 0.8) continue;
      const [lo, hi] = side === "x" ? ["left", "right"] : ["bottom", "top"], face = (e) => part.faces.find((f) => f.edge === e && f.parent === "base"), len = [top[0].x1 * scale, (o.W - top[1].x0) * scale];
      for (const e of side === "x" ? ["bottom", "top"] : ["left", "right"]) put(face(e), "len", (d - Math.abs(mid.y - level)) * scale);
      [lo, hi].forEach((e, i) => {
        const f = addFlange(part, face(e).id, "end"); put(f, "len", len[i]);
        for (const h of part.holes) { const k = side === "x" ? "u" : "v", c = h[k], full = side === "x" ? base.w : base.h, u = i ? full - c : c; if (h.face === "base" && u < len[i]) { const s = h.src[k], along = side === "x" ? h.v : h.u, sa = h.src[side === "x" ? "v" : "u"]; Object.assign(h, { face: f.id, u: Math.round(u * 1000) / 1000, v: along }); h.src.u = s; h.src.v = sa; } }
      });
      return;
    }
  }
  return { part, view: v, used: [v], title: base.outline ? "לוח בצורה חופשית" : "לוח שטוח", notes };
}

// Bring one drawn feature (or all of a view's) onto a chosen face.
// The view's lower-left corner is the face's corner; a flange is rotated when its length runs sideways.
export function takeHoles(res, view, feats, face, len) {
  const b = view.b, k = res.scale; let at = { u: [b.x0, 0], du: [1, 0], v: [0, b.y0], dv: [0, 1] };
  if (face.id !== "base" && !(near(view.W * k, len, 0.3) && !near(view.H * k, len, 0.3))) at = { u: [0, b.y0], du: [0, 1], v: [b.x0, 0], dv: [1, 0] };
  const hs = feats.map((f) => res.importHole(f.hole, at, face.id)), sides = [view.W * k, view.H * k];
  res.chain(hs, at.du[0] ? "u" : "v", [0, sides[0]]); res.chain(hs, at.du[0] ? "v" : "u", [0, sides[1]]);
  return hs;
}
