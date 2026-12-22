// Sheet-metal part model -> flat pattern. Pure maths, no DOM.
//
// A part is a tree of rectangular faces. The base has four edges (left/right/top/bottom);
// every flange has three free ones (end/lo/hi). Any edge can carry flanges, which is what
// lets one model cover plates, L/U/Z/hat profiles, boxes, return lips and corner tabs.
//
// Coordinates are those a drawing uses, measured on the OUTSIDE of the bent part:
//   base   : u = X from the left,  v = Y from the bottom
//   flange : u = distance from the parent's outer face, v = position along the bend,
//            in the parent's own coordinate (so it keeps measuring from the part's edge)
//
// Outlines are vertex lists {x, y, b}; b is the DXF bulge of the segment that leaves the
// vertex (tan(sweep/4), positive = CCW), so arcs stay exact all the way into the file.

const Q = Math.tan(Math.PI / 8), EPS = 1e-6, rad = (d) => d * Math.PI / 180;
export const BASE_EDGES = ["bottom", "right", "top", "left"], FLANGE_EDGES = ["end", "lo", "hi"];

const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
const neg = (a) => [-a[0], -a[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

export function bend(t, R, K, angle) {
  const a = rad(angle);
  const BA = a * (R + K * t);
  // Up to 90° legs are dimensioned to the outer apex; past that the apex runs away and
  // drawings use the outer tangent instead (DIN 6935).
  const SB = (R + t) * (angle <= 90 ? Math.tan(a / 2) : 1);
  return { BA, SB, BD: 2 * SB - BA };
}

export const kids = (part, id, edge) => part.faces.filter((f) => f.parent === id && (!edge || f.edge === edge));
export const faceOf = (part, id) => part.faces.find((f) => f.id === id);

// Outer length of a dimension that may have been given as an inside one.
function outer(part, len, inner, edges) {
  if (!inner) return len;
  return len + edges.reduce((s, k) => s + (k ? part.t * Math.tan(rad(Math.min(k.angle, 90)) / 2) : 0), 0);
}

export function flatten(part) {
  const errors = [], warnings = [];
  const err = (msg, where) => errors.push({ msg, where }), warn = (msg, where) => warnings.push({ msg, where });
  const { t, R, K } = part, base = faceOf(part, "base");

  const need = (o, keys, id, label) => keys.forEach(([k, name, zeroOk]) => {
    if (!Number.isFinite(o[k])) err(`${label}: חסר ${name}`, [id, k]);
    else if (zeroOk ? o[k] < 0 : o[k] <= 0) err(`${label}: ${name} ${zeroOk ? "לא יכול להיות שלילי" : "חייב להיות גדול מ-0"}`, [id, k]);
  });
  const flat = part.faces.length === 1;
  need(part, flat ? [] : [["t", "עובי"], ["R", "רדיוס כיפוף", 1], ["K", "K-Factor"]], "part", "חומר");
  if (!flat && K >= 1) err("K-Factor חייב להיות קטן מ-1 (בדרך כלל 0.3 עד 0.5)", ["part", "K"]);
  if (!(part.relief >= 0)) err("הקלת פינה: צריך מספר, או 0 לבלי", ["part", "relief"]);
  for (const f of part.faces) {
    if (f === base) need(f, [["w", "אורך"], ["h", "רוחב"], ["r", "רדיוס פינות", 1]], f.id, f.name);
    else {
      need(f, [["len", "אורך"], ["angle", "זווית"], ["r", "רדיוס פינות", 1]], f.id, f.name);
      if (f.angle > 180) err(`${f.name}: זווית הכיפוף היא עד 180°`, [f.id, "angle"]);
    }
  }
  if (errors.length) return { errors, warnings };

  // ---- layout: every face gets its frame, extents and (u,v) -> flat map ----
  const faces = new Map(), bends = [];
  const sbOn = (id, edge) => { const k = kids(part, id, edge)[0]; return k ? bend(t, R, K, k.angle).SB : 0; };
  const place = (f, at) => {
    const g = { f, ...at };
    if (f === base) {
      const has = (e) => kids(part, "base", e)[0];
      const W = outer(part, f.w, f.wIn, [has("left"), has("right")]), H = outer(part, f.h, f.hIn, [has("top"), has("bottom")]);
      const [l, r, b, tp] = ["left", "right", "bottom", "top"].map((e) => sbOn("base", e));
      Object.assign(g, { U: [0, W], V: [0, H], FU: [l, W - r], FV: [b, H - tp], map: (u, v) => [u - l, v - b], det: 1 });
    } else {
      const { BA, SB, BD } = bend(t, R, K, f.angle), E = kids(part, f.id, "end")[0];
      const len = outer(part, f.len, f.inner, [f, E]);
      const v0 = Number.isFinite(f.from) ? f.from : at.auto[0], v1 = Number.isFinite(f.to) ? f.to : at.auto[1];
      Object.assign(g, { BA, SB, BD, U: [0, len], V: [v0, v1],
        FU: [SB, len - sbOn(f.id, "end")], FV: [v0 + sbOn(f.id, "lo"), v1 - sbOn(f.id, "hi")],
        map: (u, v) => add(add(at.A, at.e, v), at.n, BA + u - SB), det: Math.sign(at.n[0] * at.e[1] - at.n[1] * at.e[0]) });
    }
    faces.set(f.id, g);
    if (g.FU[1] - g.FU[0] < EPS || g.FV[1] - g.FV[0] < EPS) {
      const inU = g.FU[1] - g.FU[0] < EPS, lost = inU ? g.U[1] - (g.FU[1] - g.FU[0]) : g.V[1] - g.V[0] - (g.FV[1] - g.FV[0]);
      return err(`${f.name}: קצר מדי לכיפוף. צריך יותר מ-${lost.toFixed(2)} מ"מ (מידה חיצונית)`, [f.id, f === base ? (inU ? "w" : "h") : inU ? "len" : "to"]);
    }
    for (const k of kids(part, f.id)) {
      const [n, e, A, auto, edge] = f === base ? {
        right: [[1, 0], [0, 1], g.map(g.FU[1], 0), g.FV, g.FV], left: [[-1, 0], [0, 1], g.map(g.FU[0], 0), g.FV, g.FV],
        top: [[0, 1], [1, 0], g.map(0, g.FV[1]), g.FU, g.FU], bottom: [[0, -1], [1, 0], g.map(0, g.FV[0]), g.FU, g.FU] }[k.edge]
        : { end: [at.n, at.e, g.map(g.FU[1], 0), g.FV, g.FV], lo: [neg(at.e), at.n, g.map(0, g.FV[0]), g.FU, g.FU], hi: [at.e, at.n, g.map(0, g.FV[1]), g.FU, g.FU] }[k.edge];
      place(k, { n, e, A, auto, edge });
    }
  };
  place(base, {});
  if (errors.length) return { errors, warnings };

  // ---- outline: walk the tree counter-clockwise ----
  const out = [];
  const emit = (p, o = {}) => {
    const l = out[out.length - 1];
    if (l && Math.hypot(l.x - p[0], l.y - p[1]) < EPS) return Object.assign(l, o);
    out.push({ x: p[0], y: p[1], ...o });
  };
  // One free edge of a face, from corner to corner, detouring around whatever grows on it.
  const edge = (id, name, at, rising) => {
    const ks = kids(part, id, name).map((k) => faces.get(k.id)).sort((a, b) => (a.V[0] - b.V[0]) * (rising ? 1 : -1));
    ks.forEach((g, i) => { if (i && (rising ? ks[i - 1].FV[1] > g.FV[0] + EPS : ks[i - 1].FV[0] < g.FV[1] - EPS)) err(`${g.f.name} חופפת ל${ks[i - 1].f.name}`, [g.f.id, "from"]); });
    ks.forEach(walk);
    return ks.length > 0;
  };
  const corner = (g, p, k1, k2) => emit(p, k1 && k2 ? { relief: true } : k1 || k2 ? {} : { r: g.f.r, style: g.f.corner });
  function walk(g) {
    const { n, e, FU, FV, SB, BA, map } = g, up = -n[1] * e[0] + n[0] * e[1] > 0; // travel direction vs +v
    const clip = (v) => Math.min(Math.max(v, g.edge[0]), g.edge[1]);
    const [a, b] = up ? FV : [FV[1], FV[0]], [s1, s2] = up ? ["lo", "hi"] : ["hi", "lo"];
    if (Math.abs(clip(FV[1]) - clip(FV[0])) < EPS) return err(`${g.f.name}: לא נוגעת בחלק. בדוק את "מ-" ו"עד"`, [g.f.id, "from"]);
    const has = (s) => kids(part, g.f.id, s).length > 0;
    const root = (v) => add(map(SB, clip(v)), n, -BA);
    emit(root(a)); emit(map(SB, clip(a)));
    emit(map(SB, a), has(s1) ? { relief: true } : {});
    edge(g.f.id, s1, a, true);
    corner(g, map(FU[1], a), has(s1), has("end"));
    edge(g.f.id, "end", FU[1], up);
    corner(g, map(FU[1], b), has("end"), has(s2));
    edge(g.f.id, s2, b, false);
    emit(map(SB, b), has(s2) ? { relief: true } : {});
    emit(map(SB, clip(b))); emit(root(b));
    const mid = (v) => add(root(v), n, BA / 2);
    bends.push({ id: g.f.id, a: mid(FV[0]), b: mid(FV[1]), angle: g.f.angle, dir: g.f.dir, BA, SB, BD: g.BD,
      zone: [root(FV[0]), map(SB, clip(FV[0])), map(SB, clip(FV[1])), root(FV[1])] });
  }
  const B = faces.get("base");
  let contour;
  if (base.outline) contour = shape(base);
  else {
    const has = (e) => kids(part, "base", e).length > 0, [u0, u1] = B.FU, [v0, v1] = B.FV;
    corner(B, B.map(u0, v0), has("left"), has("bottom")); edge("base", "bottom", v0, true);
    corner(B, B.map(u1, v0), has("bottom"), has("right")); edge("base", "right", u1, true);
    corner(B, B.map(u1, v1), has("right"), has("top")); edge("base", "top", v1, false);
    corner(B, B.map(u0, v1), has("top"), has("left")); edge("base", "left", u0, false);
    contour = finish(out, part.relief / 2, err);
  }

  // ---- holes ----
  const cuts = part.holes.map((h, i) => {
    const g = faces.get(h.face), label = `חור ${i + 1}`, where = (k) => ["hole", i, k];
    const bad = (k, m) => { err(`${label}: ${m}`, where(k)); return null; };
    if (!g) return bad("face", "הדופן שלו נמחקה");
    for (const k of ["u", "v"]) if (!Number.isFinite(h[k])) return bad(k, "חסר מיקום");
    for (const [k, name] of HOLE_FIELDS[h.kind]) if (k !== "side" && !(k === "ang" ? Number.isFinite(h[k]) : k === "r" ? h[k] >= 0 : h[k] > 0)) return bad(k, `${name}: ערך לא תקין`);
    if (h.kind === "d" && h.flat >= h.rad) return bad("flat", "המרחק לצד השטוח חייב להיות קטן מהרדיוס");
    if (h.kind === "slot" && h.len < h.wid) return bad("len", "אורך החריץ חייב להיות לפחות כרוחבו");
    if (h.kind === "rect" && h.r > Math.min(h.a, h.b) / 2) return bad("r", "רדיוס גדול מדי למלבן");
    const c = g.map(h.u, h.v), local = holeShape(h);
    const verts = local && local.map((p) => { const q = g.map(h.u + p.x, h.v + p.y); return { x: q[0], y: q[1], b: p.b * g.det }; });
    const pts = verts ? sample(verts) : circlePts(c, h.d / 2);
    return { i, face: h.face, c, r: h.kind === "round" ? h.d / 2 : 0, verts, pts, g };
  });

  const shell = sample(contour), box = bounds(shell);
  if (selfCrosses(shell)) err("חלקים בפריסה עולים זה על זה. הקטן אורך, או שנה את \"מ-\" ו\"עד\" של אחת הדפנות", ["part", "relief"]);
  for (const c of cuts) {
    if (!c) continue;
    const label = `חור ${c.i + 1}`;
    if (!c.pts.every((p) => inside(p, shell)) || crosses(c.pts, shell)) err(`${label}: חורג מקו המתאר של החלק`, ["hole", c.i, "u"]);
    else if (bends.some((b) => { const z = bounds(b.zone), q = bounds(c.pts); return q.x0 < z.x1 - EPS && q.x1 > z.x0 + EPS && q.y0 < z.y1 - EPS && q.y1 > z.y0 + EPS; }))
      warn(`${label}: נכנס לאזור הכיפוף ויתעוות בכיפוף`, ["hole", c.i, "u"]);
    for (const d of cuts) if (d && d.i < c.i && (crosses(c.pts, d.pts) || inside(c.pts[0], d.pts) || inside(d.pts[0], c.pts))) err(`${label} חופף לחור ${d.i + 1}`, ["hole", c.i, "u"]);
  }
  const shift = (p) => { p.x -= box.x0; p.y -= box.y0; };          // file origin = bottom-left of the blank
  const sh2 = (p) => [p[0] - box.x0, p[1] - box.y0];
  contour.forEach(shift);
  for (const c of cuts) if (c) { c.verts?.forEach(shift); c.c = sh2(c.c); }
  for (const b of bends) { b.a = sh2(b.a); b.b = sh2(b.b); b.zone = b.zone.map(sh2); }
  const plates = [...faces.values()].map((g) => ({ id: g.f.id, name: g.f.name, U: g.U, V: g.V, flatU: g.FU, flatV: g.FV,
    poly: base.outline ? sample(contour) : [[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => sh2(g.map(g.FU[i], g.FV[j]))) }));
  return { errors, warnings, contour, cuts, bends, faces: plates, w: box.x1 - box.x0, h: box.y1 - box.y0 };
}

// A traced outline at the size typed in the form. Works like a CAD "stretch": everything past
// the middle moves, so corner radii and notches keep their own size.
function shape(f) {
  const b = bounds(sample(f.outline, 0.001)), dx = f.w - (b.x1 - b.x0), dy = f.h - (b.y1 - b.y0), mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2;
  return f.outline.map((v) => ({ ...v, x: v.x - b.x0 + (v.x > mx ? dx : 0), y: v.y - b.y0 + (v.y > my ? dy : 0) }));
}

// Turn flagged corners into real geometry: rounded / chamfered outer corners, and the
// round relief hole where two bends meet at an inner corner.
function finish(vs, relief, err) {
  while (vs.length > 1 && Math.hypot(vs[0].x - vs.at(-1).x, vs[0].y - vs.at(-1).y) < EPS) Object.assign(vs[0], { ...vs.pop(), ...vs[0] });
  const n = vs.length, res = [];
  const seg = vs.map((v, i) => { const w = vs[(i + 1) % n]; const L = Math.hypot(w.x - v.x, w.y - v.y); return { L, d: [(w.x - v.x) / L, (w.y - v.y) / L] }; });
  const cutBack = vs.map((v, i) => {
    const turn = seg[(i + n - 1) % n].d[0] * seg[i].d[1] - seg[(i + n - 1) % n].d[1] * seg[i].d[0];
    if (v.r > 0 && turn > 0.5) return v.r;
    if (v.relief && relief > 0 && turn < -0.5) return -relief;
    return 0;
  });
  vs.forEach((v, i) => {
    if (Math.abs(cutBack[i]) + Math.abs(cutBack[(i + 1) % n]) > seg[i].L + EPS) {
      const c = Math.max(cutBack[i], cutBack[(i + 1) % n]) > 0;
      if (!err.once) err(c ? "רדיוס הפינות גדול מדי לדופן" : "הקלת הפינה גדולה מדי", ["part", "relief"]);
      err.once = true;
    }
    const k = cutBack[i], a = seg[(i + n - 1) % n].d, b = seg[i].d;
    if (!k) return res.push({ x: v.x, y: v.y, b: 0 });
    const r = Math.abs(k);
    res.push({ x: v.x - a[0] * r, y: v.y - a[1] * r, b: k > 0 ? (v.style === "chamfer" ? 0 : Q) : -Math.tan(rad(270) / 4) }, { x: v.x + b[0] * r, y: v.y + b[1] * r, b: 0 });
  });
  // drop zero-length pieces and vertices in the middle of a straight run
  const nz = res.filter((v, i) => { const w = res[(i + 1) % res.length]; return Math.hypot(w.x - v.x, w.y - v.y) > EPS; });
  return nz.filter((v, i) => {
    const p = nz[(i + nz.length - 1) % nz.length], w = nz[(i + 1) % nz.length];
    return v.b || p.b || Math.abs((v.x - p.x) * (w.y - v.y) - (v.y - p.y) * (w.x - v.x)) > EPS;
  });
}

// kind -> [key, Hebrew label]
export const HOLE_FIELDS = {
  round: [["d", "קוטר"]],
  slot: [["len", "אורך כולל"], ["wid", "רוחב"], ["ang", "זווית"]],
  rect: [["a", "צלע א"], ["b", "צלע ב"], ["r", "רדיוס פינות"]],
  d: [["rad", "רדיוס"], ["flat", "מהמרכז לצד השטוח"], ["side", "הצד השטוח"]],
  free: [],
};
// Outline around the hole's centre in (u,v); null for a plain circle.
export function holeShape(h) {
  const rot = (vs, a) => { const c = Math.cos(a), s = Math.sin(a); return vs.map((p) => ({ x: p.x * c - p.y * s, y: p.x * s + p.y * c, b: p.b })); };
  if (h.kind === "round") return null;
  if (h.kind === "free") return h.verts;
  if (h.kind === "slot") {
    const r = h.wid / 2, l = h.len / 2 - r;
    if (l < EPS) return [{ x: -r, y: 0, b: 1 }, { x: r, y: 0, b: 1 }];
    return rot([{ x: -l, y: -r, b: 0 }, { x: l, y: -r, b: 1 }, { x: l, y: r, b: 0 }, { x: -l, y: r, b: 1 }], rad(h.ang));
  }
  if (h.kind === "rect") {
    const a = h.a / 2, b = h.b / 2;
    return finish([[-a, -b], [a, -b], [a, b], [-a, b]].map(([x, y]) => ({ x, y, r: h.r })), 0, () => {});
  }
  const half = Math.sqrt(h.rad ** 2 - h.flat ** 2);
  return rot([{ x: h.flat, y: half, b: Math.tan((2 * Math.PI - 2 * Math.acos(h.flat / h.rad)) / 4) }, { x: h.flat, y: -half, b: 0 }],
    { "u+": 0, "v+": Math.PI / 2, "u-": Math.PI, "v-": -Math.PI / 2 }[h.side]);
}

/* ---- polygon helpers ---- */
const circlePts = (c, r, n = 48) => Array.from({ length: n }, (_, i) => [c[0] + r * Math.cos(i * 2 * Math.PI / n), c[1] + r * Math.sin(i * 2 * Math.PI / n)]);
export function arcOf(v, w) { // bulge segment -> centre, radius, start angle, sweep
  const s = 4 * Math.atan(v.b), dx = w.x - v.x, dy = w.y - v.y, k = (1 - v.b * v.b) / (4 * v.b);
  const cx = (v.x + w.x) / 2 - dy * k, cy = (v.y + w.y) / 2 + dx * k;
  return { cx, cy, r: Math.hypot(v.x - cx, v.y - cy), a: Math.atan2(v.y - cy, v.x - cx), s };
}
export function sample(vs, tol = 0.02) {
  const pts = [];
  vs.forEach((v, i) => {
    pts.push([v.x, v.y]);
    if (!v.b) return;
    const { cx, cy, r, a, s } = arcOf(v, vs[(i + 1) % vs.length]);
    const n = Math.max(2, Math.ceil(Math.abs(s) / (2 * Math.acos(Math.max(0, 1 - tol / r)))));
    for (let j = 1; j < n; j++) pts.push([cx + r * Math.cos(a + s * j / n), cy + r * Math.sin(a + s * j / n)]);
  });
  return pts;
}
export function bounds(pts) {
  const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const [x, y] of pts) { b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y); }
  return b;
}
export function inside([x, y], poly) {
  let c = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
  }
  return c;
}
const side = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
const cut = (a, b, c, d) => side(a, b, c) * side(a, b, d) < -EPS && side(c, d, a) * side(c, d, b) < -EPS;
const crosses = (P, R) => P.some((p, i) => R.some((r, j) => cut(p, P[(i + 1) % P.length], r, R[(j + 1) % R.length])));
function selfCrosses(P) {
  for (let i = 0; i < P.length; i++) for (let j = i + 2; j < P.length; j++) if (cut(P[i], P[i + 1], P[j], P[(j + 1) % P.length])) return true;
  // Flanges can also overlap edge-on-edge without any proper crossing: shrink-test their midpoints.
  return Math.abs(P.reduce((s, p, i) => { const q = P[(i + 1) % P.length]; return s + p[0] * q[1] - q[0] * p[1]; }, 0)) < EPS;
}

/* ---- folded view: outer surfaces only, as 3D polygons ---- */
export function fold(part, flat) {
  const v3 = (a, b, k) => a.map((x, i) => x + b[i] * k), out = [];
  const by = Object.fromEntries(flat.faces.map((f) => [f.id, f]));
  const go = (f, O, n, e, N) => {
    const g = by[f.id], at = (u, v) => v3(v3(O, n, u), e, v);
    const free = f.outline ? sample(shape(f), 0.2) : [[0, 0], [1, 0], [1, 1], [0, 1]].map(([i, j]) => [g.U[i], g.V[j]]);
    const holes = part.holes.filter((h) => h.face === f.id).map((h) => {
      const s = holeShape(h); return (s ? sample(s, 0.2) : circlePts([0, 0], h.d / 2, 20)).map(([x, y]) => at(h.u + x, h.v + y));
    });
    out.push({ id: f.id, poly: free.map((p) => at(...p)), holes, O, n, e, N });
    for (const k of kids(part, f.id)) {
      const [o, n1, e1] = f.id === "base" ? { right: [at(g.U[1], 0), n, e], left: [at(0, 0), n.map((x) => -x), e], top: [at(0, g.V[1]), e, n], bottom: [at(0, 0), e.map((x) => -x), n] }[k.edge]
        : { end: [at(g.U[1], 0), n, e], lo: [at(0, g.V[0]), e.map((x) => -x), n], hi: [at(0, g.V[1]), e, n] }[k.edge];
      const a = rad(k.angle), s = k.dir === "down" ? -1 : 1;
      go(k, o, n1.map((x, i) => x * Math.cos(a) + N[i] * Math.sin(a) * s), e1, N.map((x, i) => x * Math.cos(a) - n1[i] * Math.sin(a) * s));
    }
  };
  go(faceOf(part, "base"), [0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]);
  return out;
}

// Same point in space, in another face's coordinates (only when the two faces are parallel).
export function reproject(part, flat, h, to) {
  const F = fold(part, flat), a = F.find((f) => f.id === h.face), b = F.find((f) => f.id === to), d3 = (p, q) => p.reduce((s, x, i) => s + x * q[i], 0);
  if (!a || !b || Math.abs(d3(a.N, b.N)) < 0.999) return null;
  const p = a.O.map((o, i) => o + a.n[i] * h.u + a.e[i] * h.v - b.O[i]), r2 = (x) => Math.round(x * 1000) / 1000;
  return { u: r2(d3(p, b.n)), v: r2(d3(p, b.e)) };
}

/* ---- building parts ---- */
const EDGE_NAME = { right: "דופן ימין", left: "דופן שמאל", top: "דופן עליונה", bottom: "דופן תחתונה" };
export function addFlange(part, parent, edge, o = {}) {
  let i = 1; while (faceOf(part, "f" + i)) i++;
  const p = faceOf(part, parent), horiz = p.axis; // does v run along X?
  const twins = kids(part, parent, edge).length;
  const base = parent === "base", axis = base ? (edge === "top" || edge === "bottom" ? "x" : "y") : edge === "end" ? p.axis : "u";
  const root = p.name.replace(/^(דופן|שפה) /, "");
  const nm = base ? EDGE_NAME[edge] : edge === "end" ? `שפה ${root}` + (p.name.startsWith("שפה") ? " נוספת" : "")
    : `לשונית ${horiz === "x" ? (edge === "lo" ? "שמאל" : "ימין") : horiz === "y" ? (edge === "lo" ? "למטה" : "למעלה") : edge === "lo" ? "א" : "ב"} של ${root}`;
  const f = { id: "f" + i, parent, edge, axis, name: nm + (twins ? ` ${twins + 1}` : ""), len: 20, inner: false, angle: 90, dir: "up", from: null, to: null, r: 0, corner: "round", ...o };
  part.faces.push(f);
  return f;
}
export function removeFace(part, id) {
  kids(part, id).forEach((k) => removeFace(part, k.id));
  part.faces = part.faces.filter((f) => f.id !== id);
  part.holes = part.holes.filter((h) => h.face !== id);
}
export const newPart = (w, h, o = {}) => ({ t: 1.5, R: 1.5, K: 0.44, relief: 0, holes: [], ...o,
  faces: [{ id: "base", name: "בסיס", w, h, wIn: false, hIn: false, r: 0, corner: "round", ...o.base }] });

export const PRESETS = {
  plate: ["לוח שטוח", () => newPart(100, 60)],
  L: ["זווית L", () => { const p = newPart(60, 40); addFlange(p, "base", "right", { len: 40 }); return p; }],
  U: ["תעלת U", () => { const p = newPart(50, 40); addFlange(p, "base", "left", { len: 30 }); addFlange(p, "base", "right", { len: 30 }); return p; }],
  Z: ["פרופיל Z", () => { const p = newPart(40, 40); addFlange(p, "base", "left", { len: 25, dir: "down" }); addFlange(p, "base", "right", { len: 25 }); return p; }],
  hat: ["כובע", () => { const p = newPart(40, 40); for (const e of ["left", "right"]) { const f = addFlange(p, "base", e, { len: 25, dir: "down" }); addFlange(p, f.id, "end", { len: 18, dir: "up" }); } return p; }],
  box: ["קופסה", () => { const p = newPart(100, 80, { relief: 3 }); for (const e of BASE_EDGES) addFlange(p, "base", e, { len: 30 }); return p; }],
  lips: ["קופסה עם שפות", () => { const p = PRESETS.box[1](); for (const e of ["left", "right"]) addFlange(p, kids(p, "base", e)[0].id, "end", { len: 12 }); return p; }],
};
