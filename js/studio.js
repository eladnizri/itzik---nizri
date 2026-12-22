// The page: upload a drawing, check the numbers it produced, download the DXF.
import { PRESETS, HOLE_FIELDS, BASE_EDGES, FLANGE_EDGES, flatten, fold, holeShape, reproject, sample, bounds, arcOf, addFlange, removeFace, kids, faceOf } from "./part.js";
import { toDXF } from "./dxf.js";

const $ = (s, r = document) => r.querySelector(s), $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const store = { get(k) { try { return localStorage.getItem(k); } catch { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

let part = null, flat = null, dwg = null; // dwg: { name, bytes?, page, views, res, url, reader }
let active = null, mode = null, sel = "base", tab = "flat", history = [], exact = true, withBends = true;

/* ---------- state ---------- */
const snap = () => JSON.stringify(part);
function change(fn) { history.push(snap()); if (history.length > 100) history.shift(); fn(); render(); }
function setPart(p) {
  const k = parseFloat(store.get("sheet.K")); if (k > 0 && k < 1) p.K = k;
  p.src ??= {}; for (const o of [...p.faces, ...p.holes]) o.src ??= {};
  part = p; sel = "base"; active = null;
}
// Paths name a value: ["part","t"], ["f2","len"], ["hole",0,"d"]
const owner = (w) => (w[0] === "part" ? part : w[0] === "hole" ? part.holes[w[1]] : faceOf(part, w[0]));
const keyOf = (w) => w[w.length - 1];
const parse = (s) => { // plain number, comma decimals, or a sum such as 61-43
  s = s.trim().replace(/,/g, "."); if (!s) return NaN;
  if (!/^[\d.+\-*/() ]+$/.test(s)) return NaN;
  try { return Number(Function(`"use strict";return(${s})`)()); } catch { return NaN; }
};
const show = (v) => (Number.isFinite(v) ? String(Math.round(v * 1e4) / 1e4) : "");

/* ---------- loading ---------- */
async function load(file) {
  toast("קורא את השרטוט…", 60000);
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    dwg?.url && URL.revokeObjectURL(dwg.url);
    if (file.type.startsWith("image/")) {
      const url = URL.createObjectURL(file), im = new Image(); im.src = url; await im.decode();
      dwg = { name: file.name, url, page: { w: im.naturalWidth / 4, h: im.naturalHeight / 4, texts: [], pages: 1 }, views: [], image: true };
      fromPreset("plate", true);
    } else {
      const [mupdf, reader] = await Promise.all([import("../vendor/mupdf/mupdf.js"), import("./drawing.js")]);
      dwg = { name: file.name, bytes, mupdf, reader }; openPage(0);
    }
    toast("");
  } catch (e) { console.error(e); dwg = null; toast("לא הצלחתי לפתוח את הקובץ. ודא שזה PDF תקין ולא נעול בסיסמה.", 8000); }
}
function openPage(n) {
  const page = dwg.reader.readPage(dwg.mupdf, dwg.bytes, n);
  dwg.url && URL.revokeObjectURL(dwg.url);
  Object.assign(dwg, { no: n, page, url: URL.createObjectURL(new Blob([page.png], { type: "image/png" })), views: dwg.reader.findViews(page), scale: 0, firstAngle: undefined, view: undefined });
  analyse();
}
function analyse(view = dwg.view) {
  dwg.view = view;
  const r = dwg.res = dwg.reader.analyse(dwg.page, dwg.views, { scale: dwg.scale, firstAngle: dwg.firstAngle, view });
  if (!r.part) return fromPreset("plate", true);
  setPart(r.part); begin();
}
function fromPreset(k, keep) {
  const p = PRESETS[k][1]();
  if (dwg) { // example numbers must not slip into a real part
    for (const f of p.faces) f.src = f.id === "base" ? { w: { s: "missing" }, h: { s: "missing" } } : { len: { s: "missing" } };
    const t = dwg.res?.tText; p.src = { t: t || { s: "missing" }, ...(p.faces.length > 1 && { R: { s: "missing" } }) }; if (t) p.t = t.v;
    if (keep) dwg.res = { ...dwg.res, title: "", notes: [dwg.image ? "מתמונה אי אפשר לקרוא מידות. היא מוצגת לצד הטופס, והמספרים מוקלדים ידנית" : "לא זיהיתי את צורת החלק בשרטוט. בחר את הצורה הקרובה ביותר, ואז לחץ על שדה ועל המספר בשרטוט"], used: [] };
    else dwg.res = { ...dwg.res, title: PRESETS[k][0], notes: ["לחץ על שדה, ואז על המספר המתאים בשרטוט"], used: [] };
  }
  setPart(p); begin();
}
function begin() {
  $("#start").hidden = true; $("#work").hidden = $("#bar").hidden = $("#restart").hidden = false;
  $("#viewer").classList.toggle("nodraw", !dwg); setTab(dwg ? "draw" : "flat"); setMode(null); drawSheet(); render(); scrollTo(0, 0);
}

/* ---------- form ---------- */
const BADGE = { text: ["✓", "המספר כתוב בשרטוט"], measured: ["נמדד", "נמדד מהקווים, בלי מספר תואם בשרטוט. לחיצה מאשרת"], missing: ["לאישור", "ערך לדוגמה, לא נמצא בשרטוט. תקן או לחץ לאישור"] };
const badge = (w) => { const s = owner(w).src?.[keyOf(w)]?.s; return s && BADGE[s] ? (s === "text" ? `<span class="badge text" title="${BADGE[s][1]}">✓</span>` : `<button type="button" class="badge ${s}" data-ok='${JSON.stringify(w)}' title="${BADGE[s][1]}">${BADGE[s][0]}</button>`) : ""; };
const num = (w, label, ph = "") => `<div class="f"><span><label for="${w.join("_")}">${label}</label>${badge(w)}</span><input id="${w.join("_")}" data-w='${JSON.stringify(w)}' inputmode="decimal" autocomplete="off" placeholder="${ph}" value="${show(owner(w)[keyOf(w)])}"></div>`;
const pick = (w, label, opts) => `<div class="f"><span><label for="${w.join("_")}">${label}</label></span><select id="${w.join("_")}" data-w='${JSON.stringify(w)}'>${opts.map(([v, n]) => `<option value="${v}"${String(owner(w)[keyOf(w)]) === String(v) ? " selected" : ""}>${n}</option>`).join("")}</select></div>`;
const IN_OUT = [["false", "חיצונית"], ["true", "פנימית"]];

function faceCard(f) {
  const id = f.id, isBase = id === "base", bent = part.faces.length > 1, along = f.axis === "x" ? "X" : f.axis === "y" ? "Y" : "גובה";
  const sideways = kids(part, id, "left").length + kids(part, id, "right").length, updown = kids(part, id, "top").length + kids(part, id, "bottom").length;
  const hs = part.holes.map((h, i) => [h, i]).filter(([h]) => h.face === id);
  const busy = (e) => kids(part, id, e).length > 0, free = isBase ? [["left", "bottom"], ["bottom", "right"], ["right", "top"], ["top", "left"]].some(([a, b]) => !busy(a) && !busy(b)) : !busy("end") && !(busy("lo") && busy("hi"));
  const corners = !free ? "" : `${num([id, "r"], "רדיוס פינות")}${pick([id, "corner"], "סוג פינה", [["round", "מעוגלת"], ["chamfer", "קטומה 45°"]])}`;
  const edges = f.outline ? [] : isBase ? [["left", "← שמאל"], ["right", "ימין →"], ["top", "↑ למעלה"], ["bottom", "↓ למטה"]] : [["end", "בקצה"], ["lo", f.axis === "x" ? "משמאל" : f.axis === "y" ? "מלמטה" : "צד א"], ["hi", f.axis === "x" ? "מימין" : f.axis === "y" ? "מלמעלה" : "צד ב"]];
  return `<section class="card face" id="face-${id}" data-face="${id}">
    <div class="head"><h2>${esc(isBase && !bent ? "מידות הלוח" : f.name)}</h2>${isBase ? "" : `<button class="link" data-del="${id}">הסרה</button>`}</div>
    <div class="fields">${isBase
      ? `${num([id, "w"], "אורך (X)")}${sideways ? pick([id, "wIn"], "המידה נמדדת", IN_OUT) : num([id, "h"], "רוחב (Y)")}${sideways ? num([id, "h"], "רוחב (Y)") : ""}${updown ? pick([id, "hIn"], "המידה נמדדת", IN_OUT) : ""}${f.outline ? "" : corners}`
      : `${num([id, "len"], "אורך")}${pick([id, "inner"], "המידה נמדדת", IN_OUT)}${corners}`}</div>
    ${isBase ? "" : `<details${f.angle !== 90 || f.from != null || f.to != null ? " open" : ""}><summary>זווית, כיוון ורוחב הדופן</summary><div class="fields">
      ${num([id, "angle"], "זווית כיפוף (90 = ניצב)")}${pick([id, "dir"], "כיוון הכיפוף", [["up", "למעלה"], ["down", "למטה"]])}
      ${num([id, "from"], `מתחילה ב-${along}`, "אוטומטי")}${num([id, "to"], `נגמרת ב-${along}`, "אוטומטי")}</div></details>`}
    ${edges.length ? `<div class="adds"><span class="mute">הוספת כיפוף:</span>${edges.map(([e, n]) => `<button data-add="${id}" data-edge="${e}">${n}</button>`).join("")}</div>` : ""}
    ${hs.map(([h, i]) => holeCard(h, i, f)).join("")}
    <div class="adds"><button data-hole="${id}">+ חור</button>${dwg?.views.length ? `<button data-grab="${id}">+ חור מהשרטוט</button>` : ""}
      ${hs.length && !isBase ? `<button data-flip="${id}" data-ax="v">היפוך חורים לרוחב</button><button data-flip="${id}" data-ax="u">היפוך חורים לאורך</button>` : ""}</div>
  </section>`;
}
function holeCard(h, i, f) {
  const base = f.id === "base", w = (k) => ["hole", i, k];
  const sides = base ? [["u+", "ימין"], ["u-", "שמאל"], ["v+", "למעלה"], ["v-", "למטה"]] : [["u+", "הקצה"], ["u-", "הכיפוף"], ["v+", f.axis === "x" ? "ימין" : "למעלה"], ["v-", f.axis === "x" ? "שמאל" : "למטה"]];
  const size = h.kind === "free" && bounds(sample(h.verts));
  return `<div class="hole"><div class="head"><strong>חור ${i + 1}</strong><span><button class="link" data-dup="${i}">שכפול</button> <button class="link" data-rm="${i}">הסרה</button></span></div>
    <div class="fields">${h.kind === "free" ? `<p class="mute">צורה מהשרטוט, <span dir="ltr">${(size.x1 - size.x0).toFixed(2)} × ${(size.y1 - size.y0).toFixed(2)}</span></p>` : pick(w("kind"), "סוג", [["round", "עגול"], ["slot", "חריץ"], ["rect", "מלבן"], ["d", "חור D"]])}
      ${part.faces.length > 1 ? pick(w("face"), "נמצא על", part.faces.map((x) => [x.id, esc(x.name)])) : `<span></span>`}
      ${num(w("u"), base ? "X, מצד שמאל" : "מרחק מהכיפוף")}${num(w("v"), base ? "Y, מלמטה" : f.axis === "x" ? "X, מצד שמאל" : f.axis === "y" ? "Y, מלמטה" : "לאורך הכיפוף")}</div>
    ${HOLE_FIELDS[h.kind].length ? `<div class="fields three" style="margin-top:10px">${HOLE_FIELDS[h.kind].map(([k, n]) => (k === "side" ? pick(w(k), "הצד השטוח אל", sides) : num(w(k), n))).join("")}</div>` : ""}</div>`;
}
function render() { // rebuild the form; used for structural changes only, typing goes through refresh()
  const y = scrollY, bent = part.faces.length > 1, r = dwg?.res;
  $("#form").innerHTML = `${dwg ? `<section class="card"><div class="head"><h2>${r.title ? `זיהיתי: ${esc(r.title)}` : "לא זיהיתי צורה"}</h2></div>
      <p class="mute"><span class="badge text">✓</span> כתוב בשרטוט &nbsp; <span class="badge measured">נמדד</span> מהקווים, כדאי לבדוק &nbsp; <span class="badge missing">לאישור</span> חסר בשרטוט</p>
      ${r.notes?.length ? `<ul class="notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
      <details${r.title ? "" : " open"}><summary>הזיהוי לא נכון?</summary>
        ${dwg.views.length ? `<div class="adds" style="margin-top:0"><button data-mode="view">בחירת מבט אחר בשרטוט</button></div>` : ""}
        <p class="mute" style="margin-top:10px">או התחלה מצורה מוכנה:</p><div class="presets" data-presets></div>
        ${dwg.image ? "" : `<div class="fields" style="margin-top:12px"><div class="f"><span><label for="scale">קנה מידה (גודל אמיתי ÷ נייר)</label></span><input id="scale" inputmode="decimal" value="${show(r.scale || 1)}"></div>
          <div class="f"><span><label for="proj">שיטת היטל</label></span><select id="proj"><option value="3">אמריקאית (שלישית)</option><option value="1"${r.firstAngle ? " selected" : ""}>אירופאית (ראשונה)</option></select></div>
          ${dwg.page.pages > 1 ? `<div class="f"><span><label for="pageNo">עמוד</label></span><select id="pageNo">${Array.from({ length: dwg.page.pages }, (_, i) => `<option value="${i}"${i === dwg.no ? " selected" : ""}>${i + 1}</option>`).join("")}</select></div>` : ""}</div>`}
      </details></section>` : ""}
    <section class="card"><div class="head"><h2>חומר</h2></div><div class="fields ${bent ? "three" : ""}">${num(["part", "t"], "עובי")}${bent ? num(["part", "R"], "רדיוס כיפוף פנימי") + num(["part", "K"], "K-Factor") : ""}</div>
      ${bent ? `<p class="mute" style="margin-top:8px">K-Factor תלוי בחומר ובמכונה ולא מופיע בשרטוט. הערך האחרון שלך נשמר במכשיר.</p>` : ""}
      ${part.faces.some((f) => { const e = new Set(kids(part, f.id).map((k) => k.edge)); return f.id === "base" ? (e.has("left") || e.has("right")) && (e.has("top") || e.has("bottom")) : e.has("lo") || e.has("hi"); }) ? `<div class="fields" style="margin-top:10px">${num(["part", "relief"], "הקלת פינה, קוטר (0 = בלי)")}</div>` : ""}</section>
    ${ordered().map(faceCard).join("")}
    <section class="card" id="result"></section>`;
  fillPresets(); scrollTo(0, y); refresh();
  // On a phone refocusing would pop the keyboard over the drawing; the field stays marked instead.
  if (active && !matchMedia("(pointer:coarse)").matches) $(`[data-w='${JSON.stringify(active)}']`)?.focus({ preventScroll: true });
}
const ordered = () => { const o = [], go = (f) => { o.push(f); kids(part, f.id).forEach(go); }; go(faceOf(part, "base")); return o; };

function refresh() {
  flat = flatten(part);
  $$("[aria-invalid]").forEach((e) => e.removeAttribute("aria-invalid"));
  for (const e of flat.errors) $(`input[data-w='${JSON.stringify(e.where)}']`)?.setAttribute("aria-invalid", "true");
  const srcs = [part, ...part.faces, ...part.holes].flatMap((o) => Object.entries(o.src || {}).map(([k, s]) => s?.s)), missing = part.faces.length > 1 || part.src.t?.s !== "missing" ? srcs.filter((s) => s === "missing").length : srcs.filter((s) => s === "missing").length - 1;
  const measured = srcs.filter((s) => s === "measured").length, bad = flat.errors.length, ok = !bad && !missing;
  $("#dl").disabled = !ok; $("#undo").hidden = !history.length;
  $("#bar .size").textContent = flat.contour ? `${flat.w.toFixed(2)} × ${flat.h.toFixed(2)} mm` : "—";
  $("#bar .state").innerHTML = bad ? `<button class="link" data-go="err">${bad === 1 ? "דבר אחד לתיקון" : `${bad} דברים לתיקון`}</button>` : missing ? `<button class="link" data-go="missing">${missing === 1 ? "ערך אחד מחכה לאישור" : `${missing} ערכים מחכים לאישור`}</button>`
    : measured ? `<button class="link" data-go="measured">${measured === 1 ? "מידה אחת נמדדה" : `${measured} מידות נמדדו`} מהקווים, כדאי לבדוק</button>` : "גודל הפריסה, מוכן להורדה";
  const n3 = (v) => v.toFixed(3), at = (b) => (Math.abs(b.a[0] - b.b[0]) < 1e-6 ? `X = ${n3(b.a[0])}` : `Y = ${n3(b.a[1])}`);
  $("#result").innerHTML = `<div class="head"><h2>תוצאה</h2></div>${flat.contour ? `<p>גודל הפריסה: <strong dir="ltr">${n3(flat.w)} × ${n3(flat.h)}</strong> מ"מ</p>` : ""}
    ${flat.bends?.length ? `<table><thead><tr><th>קו כיפוף</th><th>מיקום</th><th>זווית</th><th>BA</th><th>BD</th></tr></thead><tbody>${flat.bends.map((b) => `<tr><td>${esc(faceOf(part, b.id).name)}</td><td class="n">${at(b)}</td><td>${show(b.angle)}° ${b.dir === "up" ? "למעלה" : "למטה"}</td><td class="n">${n3(b.BA)}</td><td class="n">${n3(b.BD)}</td></tr>`).join("")}</tbody></table>` : ""}
    ${bad ? `<ul class="errs" role="alert">${flat.errors.map((e) => `<li>${esc(e.msg)}</li>`).join("")}</ul>` : ""}
    ${flat.warnings.length ? `<ul class="warns">${flat.warnings.map((e) => `<li>${esc(e.msg)}</li>`).join("")}</ul>` : ""}
    <details><summary>הגדרות הקובץ</summary>
      <label class="check"><input type="checkbox" id="withBends"${withBends ? " checked" : ""}>לכלול קווי כיפוף בשכבת BEND</label>
      <label class="check"><input type="checkbox" id="segs"${exact ? "" : " checked"}>קשתות כקווים קצרים (רק אם התוכנה מציגה פינות ישרות במקום מעוגלות)</label></details>`;
  drawOut(); mark();
}

/* ---------- flat pattern / folded view ---------- */
let yaw = -0.6, pitch = 1.0;
function drawOut() {
  const svg = $("#out"), box = svg.getBoundingClientRect(), W = box.width, H = box.height; if (!W || !H) return;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  if (!flat.contour) { svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" direction="rtl">התצוגה תחזור אחרי תיקון המידות</text>`; return; }
  svg.innerHTML = tab === "fold" ? folded(W, H) : flatSVG(W, H);
}
function flatSVG(W, H) {
  const vx = [...new Set(flat.bends.filter((b) => Math.abs(b.a[0] - b.b[0]) < 1e-6).map((b) => b.a[0].toFixed(2)))].sort((a, b) => a - b), hy = [...new Set(flat.bends.filter((b) => Math.abs(b.a[1] - b.b[1]) < 1e-6).map((b) => b.a[1].toFixed(2)))].sort((a, b) => a - b);
  const m = { l: 46, r: hy.length ? 58 : 16, t: vx.length ? 38 : 16, b: 40 }, s = Math.min((W - m.l - m.r) / flat.w, (H - m.t - m.b) / flat.h);
  const ox = m.l + (W - m.l - m.r - flat.w * s) / 2, oy = m.t + (H - m.t - m.b - flat.h * s) / 2 + flat.h * s, X = (x) => ox + x * s, Y = (y) => oy - y * s;
  const poly = (p) => p.map((q) => `${X(q[0])},${Y(q[1])}`).join(" "), bad = new Set(flat.errors.filter((e) => e.where[0] === "hole").map((e) => e.where[1]));
  const path = (vs) => vs.map((v, i) => { const w = vs[(i + 1) % vs.length], a = v.b && arcOf(v, w); return `${i ? "" : `M${X(v.x)} ${Y(v.y)}`}${a ? `A${a.r * s} ${a.r * s} 0 ${Math.abs(v.b) > 1 ? 1 : 0} ${v.b > 0 ? 0 : 1} ${X(w.x)} ${Y(w.y)}` : `L${X(w.x)} ${Y(w.y)}`}`; }).join("") + "Z";
  let o = flat.faces.map((f) => `<polygon class="plate${f.id === sel ? " on" : ""}" data-pick="${f.id}" points="${poly(f.poly)}"><title>${esc(f.name)}</title></polygon>`).join("");
  for (const b of flat.bends) o += `<polygon class="zone" points="${poly(b.zone)}"/><path class="bend" d="M${X(b.a[0])} ${Y(b.a[1])}L${X(b.b[0])} ${Y(b.b[1])}"/>`;
  o += `<path class="cut" d="${path(flat.contour)}"/>`;
  for (const c of flat.cuts) if (c) o += `${c.verts ? `<path class="cut${bad.has(c.i) ? " badcut" : ""}" d="${path(c.verts)}"/>` : `<circle class="cut${bad.has(c.i) ? " badcut" : ""}" cx="${X(c.c[0])}" cy="${Y(c.c[1])}" r="${c.r * s}"/>`}<text x="${X(c.c[0]) + ((q) => (Math.min(q.x1 - q.x0, q.y1 - q.y0) * s < 22 ? ((q.x1 - q.x0) * s / 2 + 8) * (c.c[0] > flat.w * 0.8 ? -1 : 1) : 0))(bounds(c.pts))}" y="${Y(c.c[1]) + 4}">${c.i + 1}</text>`;
  if (part.faces.length > 1) for (const f of flat.faces) { const q = bounds(f.poly), w = (q.x1 - q.x0) * s, h = (q.y1 - q.y0) * s; if (w > f.name.length * 6.6 && h > 34) o += `<text class="m" direction="rtl" x="${X((q.x0 + q.x1) / 2)}" y="${Y(q.y1) + 15}">${esc(f.name)}</text>`; }
  const yb = oy + 14, xl = ox - 12, tx = (v, x, y, c = "") => `<text class="${c}" x="${x}" y="${y}">${v}</text>`;
  o += `<path class="dim" d="M${X(0)} ${yb - 5}v10M${X(flat.w)} ${yb - 5}v10M${X(0)} ${yb}H${X(flat.w)}M${xl - 5} ${Y(0)}h10M${xl - 5} ${Y(flat.h)}h10M${xl} ${Y(0)}V${Y(flat.h)}"/>${tx(flat.w.toFixed(2), X(flat.w / 2), yb + 16)}<text transform="translate(${xl - 6} ${Y(flat.h / 2)}) rotate(-90)">${flat.h.toFixed(2)}</text>`;
  let last = -99, up = 0; for (const x of vx) { const p = X(+x); up = p - last < 42 && !up ? 13 : 0; last = p; o += tx(x, p, Y(flat.h) - 7 - up, "b"); }
  last = 1e9; for (const y of hy) { const p = Math.min(Y(+y) + 4, last - 13); last = p; o += tx(y, X(flat.w) + 28, p, "b"); }
  return o;
}
function folded(W, H) {
  const F = fold(part, flat), rot = ([x, y, z]) => { const c = Math.cos(yaw), s = Math.sin(yaw), a = x * c - y * s, b = x * s + y * c, C = Math.cos(pitch), S = Math.sin(pitch); return [a, b * C + z * S, z * C - b * S]; };
  const all = F.map((f) => ({ ...f, P: f.poly.map(rot), H: f.holes.map((h) => h.map(rot)), n: rot(f.N) })), b = bounds(all.flatMap((f) => f.P));
  const s = Math.min((W - 50) / (b.x1 - b.x0), (H - 50) / (b.y1 - b.y0)), X = (p) => `${(W / 2 + (p[0] - (b.x0 + b.x1) / 2) * s).toFixed(1)} ${(H / 2 - (p[1] - (b.y0 + b.y1) / 2) * s).toFixed(1)}`;
  const mean = (f) => f.P.reduce((q, p) => q + p[2], 0) / f.P.length, d = (P) => "M" + P.map(X).join("L") + "Z";
  return all.sort((p, q) => mean(p) - mean(q)).map((f) => `<path data-pick="${f.id}" fill-rule="evenodd" style="fill:color-mix(in srgb,var(${f.id === sel ? "--act" : "--mute"}) ${Math.round(22 + 26 * Math.abs(f.n[2]))}%,var(--card));cursor:pointer" stroke="var(--ink)" stroke-width="1.4" stroke-linejoin="round" d="${d(f.P)}${f.H.map(d).join("")}"/>`).join("") + `<text class="m" direction="rtl" x="${W / 2}" y="${H - 10}">גרירה מסובבת את החלק</text>`;
}

/* ---------- the uploaded sheet ---------- */
let vb = null; const form = $("#form");
function drawSheet() {
  const svg = $("#draw"); if (!dwg) { svg.innerHTML = ""; return; }
  const { page, views } = dwg, Y = (y) => page.h - y, d = (P) => "M" + P.map((p) => `${p[0].toFixed(3)} ${Y(p[1]).toFixed(3)}`).join("L") + "Z";
  const dims = dwg.res?.dims || [], used = new Set(dwg.res?.used || []);
  svg.innerHTML = `<image href="${dwg.url}" width="${page.w}" height="${page.h}" preserveAspectRatio="none"/>`
    + views.map((v, i) => `<path class="view${used.has(v) ? " used" : ""}" data-v="${i}" d="${d(v.loop)}"/>`).join("")
    + views.map((v, i) => v.features.map((f, j) => `<path class="feat" data-v="${i}" data-f="${j}" d="${d(f.loop)}"/>`).join("")).join("")
    + dims.map((m, i) => `<rect class="num" data-n="${i}" x="${m.box.x - 0.8}" y="${Y(m.box.y + m.box.h) - 0.8}" width="${m.box.w + 1.6}" height="${m.box.h + 1.6}"><title>${m.value}</title></rect>`).join("") + `<g id="hot"></g>`;
  const us = (dwg.res?.used || []).map((v) => v.b); let b = { x0: 0, y0: 0, x1: page.w, y1: page.h };
  if (us.length) { b = us.reduce((a, c) => ({ x0: Math.min(a.x0, c.x0), y0: Math.min(a.y0, c.y0), x1: Math.max(a.x1, c.x1), y1: Math.max(a.y1, c.y1) })); b = { x0: b.x0 - 28, y0: b.y0 - 28, x1: b.x1 + 28, y1: b.y1 + 28 }; }
  setBox({ x: b.x0, y: Y(b.y1), w: b.x1 - b.x0, h: b.y1 - b.y0 });
}
const setBox = (b) => { vb = b; $("#draw").setAttribute("viewBox", `${b.x} ${b.y} ${b.w} ${b.h}`); };
function zoom(k, cx = vb.x + vb.w / 2, cy = vb.y + vb.h / 2) { const w = Math.min(Math.max(vb.w * k, 8), dwg.page.w * 3), q = w / vb.w; setBox({ x: cx - (cx - vb.x) * q, y: cy - (cy - vb.y) * q, w, h: vb.h * q }); }
function mark() { // show where the active value comes from, and what a tap will do
  $$(".act", form).forEach((e) => e.classList.remove("act")); if (active) $(`input[data-w='${JSON.stringify(active)}']`)?.classList.add("act");
  if (!dwg) return;
  const svg = $("#draw"), src = active && owner(active)?.src?.[keyOf(active)], box = src?.box;
  svg.setAttribute("class", mode ? mode.kind : active ? "fill" : "");
  const hot = $("#hot"); if (hot) hot.innerHTML = box && !mode ? `<rect class="hot" x="${box.x - 1}" y="${dwg.page.h - box.y - box.h - 1}" width="${box.w + 2}" height="${box.h + 2}"/>` : "";
  const label = active && $(`[data-w='${JSON.stringify(active)}']`)?.parentElement.querySelector("label")?.textContent;
  $("#hint span").textContent = mode?.kind === "view" ? "לחץ על המבט שממנו לקחת את צורת החלק" : mode?.kind === "holes" ? `לחץ על חור כדי להוסיף אותו ל${faceOf(part, mode.face)?.name}, או על שטח המבט כדי להוסיף את כולם`
    : active && dwg.res?.dims?.length ? `לחץ על מספר בשרטוט כדי להכניס אותו ל"${label}"` : dwg.image || !dwg.res?.dims?.length ? "הצג את השרטוט והקלד את המידות בטופס" : "בחר שדה בטופס, והמקור שלו יסומן כאן";
  $("#hint button").hidden = !mode;
}
function setMode(m) { mode = m; if (m) { active = null; if ($("#viewer").dataset.tab !== "draw") setTab("draw"); } mark(); }
function setTab(t) { $("#viewer").dataset.tab = t; if (t !== "draw") tab = t; $$(".tabs button").forEach((b) => b.setAttribute("aria-pressed", b.dataset.t === (t === "draw" && innerWidth >= 980 ? tab : t))); if (flat) requestAnimationFrame(drawOut); }

const pointers = new Map(); let moved = false;
const toSheet = (e) => { const m = $("#draw").getScreenCTM().inverse(); return new DOMPoint(e.clientX, e.clientY).matrixTransform(m); };
$("#draw").addEventListener("pointerdown", (e) => { pointers.set(e.pointerId, e); if (pointers.size === 1) moved = false; });
addEventListener("pointermove", (e) => {
  const p = pointers.get(e.pointerId); if (!p || !vb) return;
  if (!moved && Math.hypot(e.clientX - p.clientX, e.clientY - p.clientY) < 6) return; moved = true;
  const o = [...pointers.values()].find((q) => q.pointerId !== e.pointerId), a = toSheet(p), b = toSheet(e);
  if (o) { const c = toSheet(o), k = Math.hypot(p.clientX - o.clientX, p.clientY - o.clientY) / Math.max(1, Math.hypot(e.clientX - o.clientX, e.clientY - o.clientY)); zoom(k, c.x, c.y); }
  else setBox({ ...vb, x: vb.x + a.x - b.x, y: vb.y + a.y - b.y });
  pointers.set(e.pointerId, e);
});
for (const t of ["pointerup", "pointercancel"]) addEventListener(t, (e) => pointers.delete(e.pointerId));
$("#draw").addEventListener("wheel", (e) => { e.preventDefault(); const p = toSheet(e); zoom(Math.exp(e.deltaY * 0.0015), p.x, p.y); }, { passive: false });
$(".zoom").addEventListener("click", (e) => { const z = e.target.dataset.z; if (z === "0") setBox({ x: 0, y: 0, w: dwg.page.w, h: dwg.page.h }); else if (z) zoom(z > 0 ? 0.7 : 1.43); });
$("#draw").addEventListener("click", (e) => {
  if (moved) return; const t = e.target.dataset;
  if (t.n !== undefined && !mode) {
    if (!active) return toast("בחר קודם שדה בטופס, ואז לחץ על המספר");
    const m = dwg.res.dims[t.n], w = active, o = owner(w), k = keyOf(w);
    return change(() => { o[k] = m.kind === "d" && k === "rad" ? m.value / 2 : m.kind === "r" && k === "d" ? m.value * 2 : m.value; o.src[k] = { s: "text", box: m.box }; });
  }
  if (t.v === undefined || !mode) return;
  const view = dwg.views[t.v];
  if (mode.kind === "view") { history.push(snap()); analyse(view); return; }
  const f = faceOf(part, mode.face), feats = t.f !== undefined ? [view.features[t.f]] : view.features.filter((q) => q.hole.sure);
  const g = flat.faces?.find((q) => q.id === f.id), add = dwg.reader.takeHoles(dwg.res, view, feats, f, g ? g.U[1] : f.len).filter((h) => !part.holes.some((o) => o.face === h.face && Math.hypot(o.u - h.u, o.v - h.v) < 0.1));
  if (!add.length) return toast(feats.length ? "החור כבר ברשימה" : "אין במבט הזה חורים פשוטים. לחץ על הצורה עצמה");
  change(() => part.holes.push(...add)); toast(add.length === 1 ? `חור ${part.holes.length} נוסף` : `${add.length} חורים נוספו`);
});
$("#hint button").addEventListener("click", () => setMode(null));

let spin = null;
$("#out").addEventListener("pointerdown", (e) => { spin = { x: e.clientX, y: e.clientY, d: 0 }; });
addEventListener("pointermove", (e) => { if (!spin || tab !== "fold") return; const dx = e.clientX - spin.x, dy = e.clientY - spin.y; spin = { x: e.clientX, y: e.clientY, d: spin.d + Math.abs(dx) + Math.abs(dy) }; yaw += dx * 0.01; pitch = Math.min(1.57, Math.max(-1.57, pitch - dy * 0.01)); drawOut(); });
addEventListener("pointerup", () => setTimeout(() => (spin = null)));
$("#out").addEventListener("click", (e) => { const id = e.target.dataset.pick; if (!id || spin?.d > 6) return; choose(id); $(`#face-${id}`)?.scrollIntoView({ block: "center" }); });
function choose(id) { sel = id; $$(".face").forEach((c) => c.classList.toggle("on", c.dataset.face === id)); drawOut(); }

/* ---------- form events ---------- */
form.addEventListener("focusin", (e) => { const c = e.target.closest(".face"); if (c && c.dataset.face !== sel) choose(c.dataset.face); if (e.target.matches("input[data-w]")) { active = JSON.parse(e.target.dataset.w); mode = null; e.target.select(); mark(); } });
let typing = null;
form.addEventListener("input", (e) => {
  if (!e.target.matches("input[data-w]")) return;
  const w = JSON.parse(e.target.dataset.w), o = owner(w), k = keyOf(w);
  if (typing !== e.target.dataset.w) { typing = e.target.dataset.w; history.push(snap()); }
  o[k] = (k === "from" || k === "to") && !e.target.value.trim() ? null : parse(e.target.value);
  delete o.src[k]; e.target.parentElement.querySelector(".badge")?.remove();
  if (k === "K" && o[k] > 0 && o[k] < 1) store.set("sheet.K", o[k]);
  refresh();
});
form.addEventListener("focusout", () => (typing = null));
form.addEventListener("change", (e) => {
  const t = e.target;
  if (t.id === "withBends") { withBends = t.checked; return; }
  if (t.id === "segs") { exact = !t.checked; return; }
  if (t.id === "pageNo") { history = []; return openPage(+t.value); }
  if (t.id === "scale" || t.id === "proj") { const s = parse($("#scale").value); if (s > 0) dwg.scale = s; dwg.firstAngle = $("#proj").value === "1"; history.push(snap()); return analyse(); }
  if (!t.matches("select[data-w]")) return;
  const w = JSON.parse(t.dataset.w), o = owner(w), k = keyOf(w), v = t.value === "true" ? true : t.value === "false" ? false : t.value; active = null;
  change(() => {
    if (k === "face") { const p = flat.contour && reproject(part, flat, o, v); if (p) Object.assign(o, p); else delete o.src.u, delete o.src.v; }
    if (k === "kind") { const s = o.d || o.wid || o.a || 2 * o.rad || 6; Object.assign(o, { d: s, wid: s, len: 2 * s, ang: 0, a: s, b: s, r: o.r || 0, rad: s / 2, flat: s * 0.4, side: "u+", src: { u: o.src.u, v: o.src.v } }); }
    o[k] = v;
  });
});
form.addEventListener("click", (e) => {
  const b = e.target.closest("button"); if (!b) return; const d = b.dataset;
  if (d.ok) { const w = JSON.parse(d.ok); return change(() => delete owner(w).src[keyOf(w)]); }
  active = null;
  if (d.add) return change(() => { const f = addFlange(part, d.add, d.edge, { src: dwg ? { len: { s: "missing" } } : {} }); if (part.faces.length === 2 && dwg) part.src.R ??= { s: "missing" }; active = [f.id, "len"]; sel = f.id; });
  if (d.del) return change(() => { removeFace(part, d.del); sel = "base"; });
  if (d.hole) { const g = flat.faces?.find((f) => f.id === d.hole); return change(() => { part.holes.push({ face: d.hole, kind: "round", u: g ? r1((g.flatU[0] + g.flatU[1]) / 2) : 10, v: g ? r1((g.flatV[0] + g.flatV[1]) / 2) : 10, d: 5, src: {} }); active = ["hole", part.holes.length - 1, "u"]; }); }
  if (d.dup) return change(() => { const h = structuredClone(part.holes[d.dup]); h.u += 10; h.src = {}; part.holes.push(h); active = ["hole", part.holes.length - 1, "u"]; });
  if (d.rm) return change(() => part.holes.splice(d.rm, 1));
  if (d.grab) return setMode({ kind: "holes", face: d.grab });
  if (d.mode) return setMode({ kind: d.mode });
  if (d.flip) { const g = flat.faces?.find((f) => f.id === d.flip); if (g) change(() => { for (const h of part.holes) if (h.face === d.flip) mirror(h, d.ax, g); }); }
});
const r1 = (x) => Math.round(x * 100) / 100;
function mirror(h, ax, g) {
  const [a, b] = ax === "v" ? g.V : g.U; h[ax] = r1(a + b - h[ax]); delete h.src[ax];
  if (h.kind === "slot") h.ang = (180 - h.ang) % 180;
  if (h.side?.[0] === ax) h.side = ax + (h.side[1] === "+" ? "-" : "+");
  if (h.verts) h.verts = h.verts.map((p) => ({ x: ax === "u" ? -p.x : p.x, y: ax === "v" ? -p.y : p.y, b: -p.b }));
}

/* ---------- export and page chrome ---------- */
export function dxf() {
  const line = (vs) => (exact ? vs.map((v) => [v.x, v.y, v.b]) : sample(vs, 0.005)), polys = [];
  for (const c of flat.cuts) polys.push(c.verts ? { layer: "CUT", closed: true, pts: line(c.verts) } : { layer: "CUT", circle: [...c.c, c.r] }); // holes first, outline last
  polys.push({ layer: "CUT", closed: true, pts: line(flat.contour) });
  if (withBends) for (const b of flat.bends) polys.push({ layer: "BEND", closed: false, pts: [b.a, b.b] });
  return toDXF(polys, { CUT: 7, BEND: 1 });
}
$("#dl").addEventListener("click", () => {
  const a = document.createElement("a"), n = (dwg?.name || "part").replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 60) || "part";
  a.href = URL.createObjectURL(new Blob([dxf()], { type: "application/dxf" })); a.download = `${n}_${flat.w.toFixed(1)}x${flat.h.toFixed(1)}.dxf`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000);
});
$("#bar").addEventListener("click", (e) => { const g = e.target.dataset.go; if (!g) return; const t = g === "err" ? $("#form [aria-invalid]") || $("#result") : $(`#form .badge.${g}[data-ok]`); for (let p = t?.closest("details"); p; p = p.parentElement.closest("details")) p.open = true; t?.scrollIntoView({ block: "center" }); (t?.closest(".f")?.querySelector("input") || t)?.focus?.({ preventScroll: true }); });
$("#undo").addEventListener("click", () => { if (!history.length) return; part = JSON.parse(history.pop(), (k, v) => v); active = null; for (const o of [part, ...part.faces]) for (const k of ["t", "R", "K", "w", "h", "len", "r", "relief", "angle"]) if (o[k] === null) o[k] = NaN; if (!faceOf(part, sel)) sel = "base"; render(); });
$("#restart").addEventListener("click", () => { history = []; dwg = null; part = null; flat = null; $("#start").hidden = false; $("#work").hidden = $("#bar").hidden = $("#restart").hidden = $("#undo").hidden = true; $("#file").value = ""; });
$(".tabs").addEventListener("click", (e) => e.target.dataset.t && setTab(e.target.dataset.t));
const drop = $("#drop"); drop.addEventListener("click", () => $("#file").click());
$("#file").addEventListener("change", (e) => e.target.files[0] && load(e.target.files[0]));
addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
addEventListener("dragleave", (e) => e.relatedTarget || drop.classList.remove("over"));
addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files[0]) { history = []; load(e.dataTransfer.files[0]); } });
addEventListener("keydown", (e) => { if (e.key === "Escape" && mode) setMode(null); });
new ResizeObserver(() => flat && drawOut()).observe($(".p-out"));

const ICON = { plate: "M6 6H52V30H6Z", L: "M14 5V30H46", U: "M12 5V30H46V5", Z: "M8 6H29V30H50", hat: "M4 30H16V7H42V30H54", box: "M8 12L29 4L50 12V26L29 34L8 26ZM8 12L29 20L50 12M29 20V34", lips: "M20 6H9V30H49V6H38" };
function fillPresets() { $$("[data-presets]").forEach((b) => (b.innerHTML = Object.entries(PRESETS).map(([k, [n]]) => `<button type="button" data-preset="${k}"><svg viewBox="0 0 58 36" aria-hidden="true"><path d="${ICON[k]}"/></svg>${n}</button>`).join(""))); }
document.addEventListener("click", (e) => { const b = e.target.closest("[data-preset]"); if (b) { if (part) history.push(snap()); fromPreset(b.dataset.preset); } });
let tt; function toast(m, ms = 3500) { const t = $("#toast"); t.textContent = m; t.hidden = !m; clearTimeout(tt); if (m) tt = setTimeout(() => (t.hidden = true), ms); }
fillPresets();
