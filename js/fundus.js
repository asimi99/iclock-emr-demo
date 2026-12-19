/* iClock — fundus chart renderer (CH.fundus).
 *
 * A pure string builder: CH.fundus.svg(opts) returns the INNER markup for an
 * <svg viewBox="0 0 440 440"> element. No DOM access, so it runs under node.
 *
 *   opts = { eye: 'OD'|'OS', findings: Finding[], exam: record.eyes[eye],
 *            selectedId: string|null, labels: { [findingId]: string } }
 *
 * The chart is drawn as the examiner faces the patient: 12 is superior and
 * 3 o'clock is on the examiner's right, so the disc (nasal) sits to the RIGHT
 * of the fovea for OD and to the LEFT for OS. All positions come from
 * CH.geo.resolveFundus; this file never decides where a lesion is, only how
 * it looks. A finding the resolver could not place is not drawn at all.
 *
 * Markup per finding (classes are hooks for the app, not for styling):
 *   <g class="ch-f" data-id data-type data-assumed>
 *     <title>                       lesion name
 *     [path.ch-assumed]             thin grey dashes: the location was defaulted
 *     <g class="ch-body">           the glyph ([path.ch-srf] halo first); 30% opacity when resolved
 *     [path.ch-resolved]            dashed outline of a resolved lesion
 *     [g.ch-sealed]                 ring of laser scars round a treated lesion
 *     [g.ch-halo]                   selection halo
 *     <path class="ch-hit">         transparent, generous hit target
 *     <g class="ch-num" data-for>   circled number callout (data-for = the finding id)
 *   </g>
 * Appearance uses inline presentation attributes only, every colour comes from
 * CH.ink, and there are no <defs> and no ids: the markup can be exported as a
 * standalone image and two charts can share a page without clashing.
 * Scattered marks use a PRNG seeded from the finding id, so the same record
 * always draws the same picture.
 */
(function (root) {
  'use strict';
  const CH = (root.CH = root.CH || {});
  const fundus = (CH.fundus = CH.fundus || {});
  fundus.VIEWBOX = '0 0 440 440';

  const FONT = 'system-ui, -apple-system, Segoe UI, sans-serif';
  const TAU = Math.PI * 2;
  const ROMAN = ['XII', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI'];

  /* ── Small utilities ──────────────────────────────────────────────────── */
  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function fin(v, d) { return isNum(v) ? v : d; }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  /** Number → attribute text. Never emits NaN / Infinity / exponent junk. */
  function n(v) {
    v = +v;
    if (!isFinite(v)) return '0';
    const r = Math.round(v * 100) / 100;
    return r === 0 ? '0' : String(r);
  }
  function pt(x, y) { return n(x) + ' ' + n(y); }
  function esc(s) {
    return s == null ? '' : String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  /** An id, type or label from the record as text: a string as it is, a finite number as digits,
   *  anything else (NaN, Infinity, objects, null) as nothing, so junk never reaches the markup. */
  function txt(v) {
    if (typeof v === 'string') return v;
    return typeof v === 'number' && isFinite(v) ? String(v) : '';
  }
  /** How many marks to draw for attrs.count: a number, a numeric string, or the word the parser keeps
   *  ("a few", "several", "numerous"); the same scale as the anterior chart. Anything else: the default. */
  function countOf(v, dflt, max) {
    let k = isNum(v) ? v : NaN;
    if (typeof v === 'string') {
      const s = v.trim().toLowerCase().replace(/^an?\s+/, '');
      if (/^\d+(\.\d+)?$/.test(s)) k = parseFloat(s);
      else if (s === 'single' || s === 'one' || s === 'solitary') k = 1;
      else if (s === 'few' || s === 'couple') k = 3;
      else if (s === 'several') k = 5;
      else if (s === 'multiple') k = Math.max(5, dflt);
      else if (s === 'scattered') k = Math.max(4, Math.round(dflt * 0.6));
      else if (s === 'numerous' || s === 'many') k = Math.max(12, Math.round(dflt * 1.6));
    }
    return isFinite(k) && k > 0 ? clamp(Math.round(k), 1, max) : dflt;
  }
  /** How dense to shade a media opacity, from attrs.severity or attrs.grade as dictated ("trace",
   *  "mild", "2+", "dense"): 1 when nothing usable was said, about half for trace, about 1.6 for dense. */
  function densityOf(attrs) {
    const a = attrs || {};
    for (const v of [a.severity, a.grade]) {
      let g = NaN;
      if (isNum(v)) g = v;
      else if (typeof v === 'string') {
        const s = v.trim().toLowerCase(), m = /\d+(?:\.\d+)?/.exec(s);
        if (m) g = parseFloat(m[0]);
        else if (/^\++$/.test(s)) g = s.length;
        else if (/\btr(ace)?\b/.test(s)) g = 0.5;
        else if (/mild|slight|minimal|early/.test(s)) g = 1;
        else if (/moderate/.test(s)) g = 2;
        else if (/severe|dense|marked|significant/.test(s)) g = 3.5;
      }
      if (isFinite(g) && g > 0) return clamp(0.35 + g * 0.35, 0.5, 1.75);
    }
    return 1;
  }
  function ink(key, fallback) {
    const I = CH.ink || {};
    return I[key] || I[fallback] || I.black || '#000';
  }

  /* Seeded PRNG (FNV-1a hash → mulberry32). Same key, same sequence. */
  function hash(str) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }
  function prng(key) {
    let a = hash(String(key)) || 1;
    return function () {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /* ── Geometry in pixels ───────────────────────────────────────────────── */
  function ang(h) { return ((((h % 12) + 12) % 12)) * (TAU / 12); }
  /** Pixel point at radius rPx (pixels) and clock hour h. */
  function PX(rPx, h) {
    const a = ang(h), F = CH.FUNDUS;
    return { x: F.CX + rPx * Math.sin(a), y: F.CY - rPx * Math.cos(a) };
  }
  function discPx(eye) {
    const d = CH.geo.discCenter(eye);
    return CH.geo.fundusPx(d.x, d.y);
  }
  function steps(rPx, span, seg) {
    return Math.max(3, Math.min(260, Math.ceil(Math.abs(rPx) * span * (TAU / 12) / (seg || 5))));
  }
  function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

  function poly(pts, close) {
    if (!pts.length) return '';
    let d = 'M' + pt(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i++) d += 'L' + pt(pts[i].x, pts[i].y);
    return d + (close ? 'Z' : '');
  }
  /** Catmull-Rom spline through the points, as cubic Béziers. */
  function smooth(pts, close) {
    const m = pts.length;
    if (m < 3) return poly(pts, close);
    const P = i => (close ? pts[((i % m) + m) % m] : pts[clamp(i, 0, m - 1)]);
    let d = 'M' + pt(pts[0].x, pts[0].y);
    const last = close ? m : m - 1;
    for (let i = 0; i < last; i++) {
      const p0 = P(i - 1), p1 = P(i), p2 = P(i + 1), p3 = P(i + 2);
      d += 'C' + pt(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6) + ' ' +
        pt(p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6) + ' ' + pt(p2.x, p2.y);
    }
    return d + (close ? 'Z' : '');
  }
  function bez(p0, p1, p2, p3, m) {
    const out = [];
    for (let i = 0; i <= m; i++) {
      const t = i / m, u = 1 - t;
      const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
      out.push({ x: a * p0.x + b * p1.x + c * p2.x + d * p3.x, y: a * p0.y + b * p1.y + c * p2.y + d * p3.y });
    }
    return out;
  }
  function circleD(cx, cy, r) {
    r = Math.max(0.1, r);
    return 'M' + pt(cx - r, cy) + 'a' + n(r) + ' ' + n(r) + ' 0 1 0 ' + n(2 * r) + ' 0a' + n(r) + ' ' + n(r) + ' 0 1 0 ' + n(-2 * r) + ' 0Z';
  }
  function circlePts(cx, cy, r, m) {
    const out = [];
    for (let i = 0; i < m; i++) { const a = (i / m) * TAU; out.push({ x: cx + r * Math.sin(a), y: cy - r * Math.cos(a) }); }
    return out;
  }
  /** Closed band between two radius profiles, clockwise from `from` across `span` hours. */
  function bandPts(from, span, rOuterFn, rInnerFn, rRef) {
    const m = steps(rRef, span);
    const pts = [];
    for (let i = 0; i <= m; i++) pts.push(PX(rOuterFn(i / m), from + (span * i) / m));
    for (let i = m; i >= 0; i--) {
      const p = PX(rInnerFn(i / m), from + (span * i) / m);
      if (dist(p, pts[pts.length - 1]) > 0.05) pts.push(p);
    }
    if (pts.length > 3 && dist(pts[0], pts[pts.length - 1]) < 0.05) pts.pop();
    return pts;
  }
  /** Closed band of constant half-width H with round ends. */
  function capBandPts(from, span, rc, H) {
    const m = steps(rc, span);
    const pts = [];
    const cap = (h, sign) => {
      const a = ang(h), c = PX(rc, h);
      const ux = Math.sin(a), uy = -Math.cos(a), tx = Math.cos(a), ty = Math.sin(a);
      for (let j = 1; j < 6; j++) {
        const ph = (j / 6) * Math.PI;
        pts.push({ x: c.x + sign * H * (ux * Math.cos(ph) + tx * Math.sin(ph)), y: c.y + sign * H * (uy * Math.cos(ph) + ty * Math.sin(ph)) });
      }
    };
    for (let i = 0; i <= m; i++) pts.push(PX(rc + H, from + (span * i) / m));
    cap(from + span, 1);
    for (let i = m; i >= 0; i--) pts.push(PX(rc - H, from + (span * i) / m));
    cap(from, -1);
    return pts;
  }
  /** +1 when a closed polygon runs clockwise on screen, −1 otherwise. */
  function winding(pts) {
    let area = 0;
    for (let i = 0, m = pts.length; i < m; i++) { const a = pts[i], b = pts[(i + 1) % m]; area += a.x * b.y - b.x * a.y; }
    return area >= 0 ? 1 : -1;
  }
  /** Offset a closed polygon outward by d pixels, one point per vertex (indices are preserved). */
  function offsetSimple(pts, d) {
    const m = pts.length;
    if (m < 3 || !d) return pts.slice();
    const sgn = winding(pts);
    return pts.map((p, i) => {
      const a = pts[(i - 1 + m) % m], b = pts[(i + 1) % m];
      let tx = b.x - a.x, ty = b.y - a.y;
      const L = Math.hypot(tx, ty) || 1;
      tx /= L; ty /= L;
      return { x: p.x + sgn * ty * d, y: p.y - sgn * tx * d };
    });
  }
  /** Offset a closed polygon outward by d pixels, rounding its sharp corners (spindle tips, sector ends). */
  function offsetPoly(pts, d) {
    const m = pts.length;
    if (m < 3 || !d) return pts.slice();
    const sgn = winding(pts), out = [];
    for (let i = 0; i < m; i++) {
      const p = pts[i];
      // nearest neighbours that are not on top of this vertex
      let a = p, b = p;
      for (let k = 1; k < m && dist(a, p) < 0.05; k++) a = pts[(i - k + m) % m];
      for (let k = 1; k < m && dist(b, p) < 0.05; k++) b = pts[(i + k) % m];
      const a1 = Math.atan2(-sgn * (p.x - a.x), sgn * (p.y - a.y));      // outward normal of the edge arriving
      const a2 = Math.atan2(-sgn * (b.x - p.x), sgn * (b.y - p.y));      // and of the edge leaving
      let turn = a2 - a1;
      turn = Math.atan2(Math.sin(turn), Math.cos(turn));
      if (sgn * turn > 0.4) {
        const k = Math.min(12, Math.ceil(Math.abs(turn) / 0.35));
        for (let j = 0; j <= k; j++) { const t = a1 + (turn * j) / k; out.push({ x: p.x + Math.cos(t) * d, y: p.y + Math.sin(t) * d }); }
      } else {
        const t = a1 + turn / 2, reach = d / Math.max(0.5, Math.cos(turn / 2));
        out.push({ x: p.x + Math.cos(t) * reach, y: p.y + Math.sin(t) * reach });
      }
    }
    return out;
  }
  /** `count` points evenly spaced along a polyline (or around a closed polygon). */
  function resampleN(pts, count, closed) {
    const src = closed ? pts.concat([pts[0]]) : pts;
    let total = 0;
    for (let i = 1; i < src.length; i++) total += dist(src[i - 1], src[i]);
    if (!(total > 0) || count < 1) return [];
    const stepLen = total / (closed ? count : Math.max(1, count - 1));
    const out = [];
    let seg = 1, acc = 0;
    for (let k = 0; k < count; k++) {
      const target = k * stepLen;
      while (seg < src.length - 1 && acc + dist(src[seg - 1], src[seg]) < target) { acc += dist(src[seg - 1], src[seg]); seg++; }
      const L = dist(src[seg - 1], src[seg]) || 1;
      const t = clamp((target - acc) / L, 0, 1);
      out.push({ x: src[seg - 1].x + (src[seg].x - src[seg - 1].x) * t, y: src[seg - 1].y + (src[seg].y - src[seg - 1].y) * t });
    }
    return out;
  }
  /** Points every `spacing` pixels along a polyline. */
  function resample(pts, spacing, closed) {
    const src = closed ? pts.concat([pts[0]]) : pts;
    let total = 0;
    for (let i = 1; i < src.length; i++) total += dist(src[i - 1], src[i]);
    if (!(total > 0)) return [];
    return resampleN(pts, Math.max(closed ? 3 : 2, Math.round(total / spacing)), closed);
  }

  /* Dots drawn as round-capped specks in one path: compact for large clusters. */
  function dotsD(pts) {
    let d = '';
    for (let i = 0; i < pts.length; i++) d += 'M' + pt(pts[i].x, pts[i].y) + 'h0.01';
    return d;
  }
  function dots(pts, colour, dia, extra) {
    if (!pts.length) return '';
    return '<path d="' + dotsD(pts) + '" fill="none" stroke="' + colour + '" stroke-width="' + n(dia) + '" stroke-linecap="round"' + (extra || '') + '/>';
  }
  /** Laser-scar look: black ring with a pale centre. */
  function ringedDots(pts, dia) {
    if (!pts.length) return '';
    const d = dotsD(pts);
    return '<path d="' + d + '" fill="none" stroke="' + ink('black') + '" stroke-width="' + n(dia) + '" stroke-linecap="round"/>' +
      '<path d="' + d + '" fill="none" stroke="' + ink('paper') + '" stroke-width="' + n(dia * 0.42) + '" stroke-linecap="round"/>';
  }

  /* ── Footprints ───────────────────────────────────────────────────────────
   * What a glyph covers, used for the hit target, selection halo, laser ring,
   * fluid halo and the "location assumed" cue.
   *   { k: 'c', x, y, r }       circle
   *   { k: 'p', pts }           closed polygon
   *   { k: 'r', rIn, rOut }     ring (or disc when rIn is 0) centred on the fovea */
  function fpD(fp, pad) {
    const F = CH.FUNDUS;
    if (fp.k === 'c') return circleD(fp.x, fp.y, fp.r + pad);
    if (fp.k === 'r') return circleD(F.CX, F.CY, fp.rOut + pad) + (fp.rIn - pad > 1.5 ? circleD(F.CX, F.CY, fp.rIn - pad) : '');
    return poly(offsetPoly(fp.pts, pad), true);
  }
  function fpDots(fp, pad, spacing) {
    const F = CH.FUNDUS;
    const ring = (cx, cy, r) => circlePts(cx, cy, r, Math.max(6, Math.round((TAU * r) / spacing)));
    if (fp.k === 'c') return ring(fp.x, fp.y, fp.r + pad);
    if (fp.k === 'r') return ring(F.CX, F.CY, fp.rOut + pad).concat(fp.rIn - pad > 4 ? ring(F.CX, F.CY, fp.rIn - pad) : []);
    return resample(offsetPoly(fp.pts, pad), spacing, true);
  }
  function fpArea(fp) {
    if (fp.k === 'c') return Math.PI * fp.r * fp.r;
    if (fp.k === 'r') return Math.PI * (fp.rOut * fp.rOut - fp.rIn * fp.rIn);
    let area = 0;
    for (let i = 0, m = fp.pts.length; i < m; i++) { const a = fp.pts[i], b = fp.pts[(i + 1) % m]; area += a.x * b.y - b.x * a.y; }
    return Math.abs(area) / 2;
  }

  /* ── Glyph context ────────────────────────────────────────────────────── */
  const R_MAX = 0.985;    // outermost radius a lesion centre may take (fraction of the chart radius)
  const SEAL_PAD = 4.2;   // gap between a treated lesion and its ring of laser scars
  const FILL_OPACITY = { blue: 0.2, red: 0.74, green: 0.3, yellow: 0.42, brown: 0.72, black: 0.85, orange: 0.5 };

  function makeCtx(f, def, g, eye) {
    const F = CH.FUNDUS, R = F.R;
    // The resolver already clamps every point to 0.985 R (including one measured far off the disc or
    // fovea). This only guards the paper if a future resolver ever returns a point beyond it.
    const gr = Math.hypot(g.x, g.y), pull = gr > R_MAX ? R_MAX / gr : 1;
    const p = CH.geo.fundusPx(g.x * pull, g.y * pull);
    const dx = p.x - F.CX, dy = p.y - F.CY, dl = Math.hypot(dx, dy);
    const clock = fin(g.clock, 12);
    const span = clamp(fin(g.span, 1), 0.05, 12);
    const rPx = clamp(fin(g.r, 0), 0, R_MAX) * R;
    const inks = (def && def.ink) || {};
    // Nothing is drawn wider than the chart, and a large lesion near the edge ("a 6 DD mass at the
    // pars plana") is drawn only as large as fits on the paper, with room for its halo and laser ring.
    const VB = F.VIEWBOX || [0, 0, 440, 440];
    const room = Math.min(p.x - VB[0], VB[0] + VB[2] - p.x, p.y - VB[1], VB[1] + VB[3] - p.y);
    const fit = Math.max(F.MIN_GLYPH * R, (room - 12) / 0.8);
    const sizePx = v => Math.min(fit, clamp(fin(v, F.MIN_GLYPH), 0.01, 0.9) * R);
    const w = sizePx(g.w);
    const key = f.id != null && f.id !== '' ? 'id:' + f.id : 'tc:' + f.type + ':' + n(clock);
    return {
      f, def: def || {}, g, eye, R, CX: F.CX, CY: F.CY,
      x: p.x, y: p.y,
      ux: dl > 1 ? dx / dl : 0, uy: dl > 1 ? dy / dl : -1,
      rot: dl > 1 ? (Math.atan2(dx, -dy) * 180) / Math.PI : 0,
      clock, span, from: isNum(g.from) ? g.from : clock - span / 2,
      full: !!g.full || span >= 12,
      rPx,
      rIn: isNum(g.rInner) ? clamp(g.rInner, 0, 1) * R : Math.max(0, rPx - 5.6),
      rOut: isNum(g.rOuter) ? clamp(g.rOuter, 0, 1) * R : rPx + 5.6,
      w, h: isNum(g.h) ? sizePx(g.h) : w,
      fillKey: inks.fill || null, strokeKey: inks.stroke || null,
      fill: inks.fill ? ink(inks.fill) : null,
      stroke: inks.stroke ? ink(inks.stroke) : null,
      disc: discPx(eye),
      rnd: prng(key),
    };
  }
  const FILL = c => c.fill || 'none';
  const STROKE = c => c.stroke || c.fill || ink('line');
  const MAIN = c => c.fill || c.stroke || ink('line');
  function fillOp(c, d) { return n(FILL_OPACITY[c.fillKey] != null ? FILL_OPACITY[c.fillKey] : d); }
  /** Local frame at the lesion: −y points to the ora (anterior), +y to the posterior pole. */
  function local(c, inner) {
    return '<g transform="translate(' + pt(c.x, c.y) + ') rotate(' + n(c.rot) + ')">' + inner + '</g>';
  }
  function world(c, lx, ly) {
    const tx = -c.uy, ty = c.ux;
    return { x: c.x + lx * tx - ly * c.ux, y: c.y + lx * ty - ly * c.uy };
  }
  function fpCircle(x, y, r) { return { k: 'c', x, y, r: Math.max(2, r) }; }
  function blobPts(cx, cy, rx, ry, rnd, k, jitter) {
    const pts = [];
    const ph = rnd() * TAU;
    for (let i = 0; i < k; i++) {
      const a = ph + (i / k) * TAU;
      const j = 1 + (rnd() * 2 - 1) * jitter;
      pts.push({ x: cx + Math.cos(a) * rx * j, y: cy + Math.sin(a) * ry * j });
    }
    return pts;
  }
  /** Uniform random points inside an ellipse, optionally keeping them apart. */
  function scatter(cx, cy, rx, ry, count, rnd, minGap) {
    const pts = [];
    for (let i = 0; i < count; i++) {
      let best = null;
      for (let tries = 0; tries < 6; tries++) {
        const a = rnd() * TAU, q = Math.sqrt(rnd());
        const p = { x: cx + Math.cos(a) * rx * q, y: cy + Math.sin(a) * ry * q };
        let ok = true;
        if (minGap) for (let j = 0; j < pts.length; j++) if (dist(p, pts[j]) < minGap) { ok = false; break; }
        best = p;
        if (ok) break;
      }
      pts.push(best);
    }
    return pts;
  }
  /** Obstacle circles along an arc lesion, so callouts keep off it. */
  function arcObst(c, H) {
    const out = [];
    const m = clamp(Math.round((c.rPx * c.span * (TAU / 12)) / 9), 1, 140);
    for (let i = 0; i <= m; i++) { const p = PX(c.rPx, c.from + (c.span * i) / m); out.push({ x: p.x, y: p.y, r: H }); }
    return out;
  }
  function arcAnchor(c, H) {
    const p = PX(c.rPx, c.full ? c.clock : c.from + c.span / 2);
    return { x: p.x, y: p.y, c: H + 1 };
  }
  function arcD(r, from, span) {
    const a = PX(r, from), b = PX(r, from + span);
    return 'M' + pt(a.x, a.y) + 'A' + n(r) + ' ' + n(r) + ' 0 ' + (span > 6 ? 1 : 0) + ' 1 ' + pt(b.x, b.y);
  }
  /** A wavy line following radius rFn(t) across an arc. */
  function wavy(rFn, from, span, t0, t1, amp, rRef, phase) {
    const L = Math.abs(rRef) * span * (t1 - t0) * (TAU / 12);
    const m = Math.max(4, Math.min(300, Math.ceil(L / 3)));
    const waves = Math.max(1, Math.round(L / 15));
    const pts = [];
    for (let i = 0; i <= m; i++) {
      const u = i / m, t = t0 + (t1 - t0) * u;
      pts.push(PX(rFn(t) + amp * Math.sin(u * waves * TAU + phase), from + span * t));
    }
    return poly(pts, false);
  }

  /* ── Glyphs ───────────────────────────────────────────────────────────────
   * Each returns { body, fp, anchor?, obst?, cue? }. */
  const G = {};

  G.horseshoe = function (c) {
    const a = Math.max(c.w, 13) / 2, b = a * 1.18;
    // A "U" in the local frame: the two horns reach toward the ora (−y), the apex of the tear
    // points at the posterior pole (+y) and the flap of retina is the tongue left between the arms.
    const hx = a * 0.8, ax = a * 0.26, fy = b * 0.22;
    const d = 'M' + pt(-hx, -b) +
      'C' + pt(-a * 1.3, -b * 0.15) + ' ' + pt(-a * 0.98, b) + ' ' + pt(0, b) +
      'C' + pt(a * 0.98, b) + ' ' + pt(a * 1.3, -b * 0.15) + ' ' + pt(hx, -b) +
      'C' + pt(a * 0.6, -b * 0.3) + ' ' + pt(a * 0.52, fy) + ' ' + pt(ax, fy) +
      'L' + pt(-ax, fy) +
      'C' + pt(-a * 0.52, fy) + ' ' + pt(-a * 0.6, -b * 0.3) + ' ' + pt(-hx, -b) + 'Z';
    const mid = world(c, 0, 0);
    return {
      body: local(c, '<path d="' + d + '" fill="' + FILL(c) + '" stroke="' + STROKE(c) + '" stroke-width="1.25" stroke-linejoin="round"/>'),
      fp: fpCircle(mid.x, mid.y, a * 1.5),
    };
  };

  G.hole = function (c) {
    const r = Math.max(c.w / 2, 3.8);
    return {
      body: '<circle cx="' + n(c.x) + '" cy="' + n(c.y) + '" r="' + n(r) + '" fill="' + FILL(c) + '" stroke="' + STROKE(c) + '" stroke-width="1.3"/>',
      fp: fpCircle(c.x, c.y, r + 0.7),
    };
  };

  G.operculated = function (c) {
    const r = Math.max(c.w / 2, 4.2);
    const orx = r * 0.66, ory = r * 0.46, oy = r + 2.6 + ory;
    const mid = world(c, 0, (oy + ory - r) / 2);
    return {
      body: local(c,
        '<circle cx="0" cy="0" r="' + n(r) + '" fill="' + FILL(c) + '" stroke="' + STROKE(c) + '" stroke-width="1.3"/>' +
        '<ellipse cx="0" cy="' + n(oy) + '" rx="' + n(orx) + '" ry="' + n(ory) + '" fill="' + ink('paper') + '" stroke="' + STROKE(c) + '" stroke-width="1.1"/>'),
      fp: fpCircle(mid.x, mid.y, (oy + ory + r) / 2 + 0.7),
    };
  };

  G.tear_arc = function (c) {
    const st = ' fill="' + FILL(c) + '" stroke="' + STROKE(c) + '" stroke-width="1.3" stroke-linejoin="round"';
    const T = Math.max(8, (c.rOut - c.rIn) * 1.15);
    if (c.full) {
      const fp = { k: 'r', rIn: Math.max(0, c.rOut - T), rOut: c.rOut };
      return { body: '<path d="' + fpD(fp, 0) + '" fill-rule="evenodd"' + st + '/>', fp, anchor: arcAnchor(c, T / 2), obst: arcObst(c, T / 2) };
    }
    // Anterior edge follows the circumference; the posterior edge gapes open in the middle.
    const pts = bandPts(c.from, c.span, () => c.rOut, t => c.rOut - T * Math.pow(Math.sin(Math.PI * t), 0.6), c.rOut);
    return { body: '<path d="' + poly(pts, true) + '"' + st + '/>', fp: { k: 'p', pts }, anchor: arcAnchor(c, T / 2 + 1), obst: arcObst(c, T / 2 + 1) };
  };

  function spindle(c, H) {
    const prof = t => Math.pow(Math.max(0, Math.sin(Math.PI * t)), 0.45);
    return { prof: c.full ? () => 1 : prof, pts: c.full ? null : bandPts(c.from, c.span, t => c.rPx + H * prof(t), t => c.rPx - H * prof(t), c.rPx + H) };
  }

  G.lattice = function (c) {
    const H = Math.max(4.6, (c.rOut - c.rIn) / 2);
    const sp = spindle(c, H), col = STROKE(c);
    const fp = c.full ? { k: 'r', rIn: Math.max(0, c.rPx - H), rOut: c.rPx + H } : { k: 'p', pts: sp.pts };
    const L = c.rPx * c.span * (TAU / 12);
    const m = Math.max(2, Math.round(L / 5.5));
    let hd = '';
    for (let i = 0; i < m; i++) {
      const t0 = i / m, t1 = (i + 1) / m;
      const h0 = c.from + c.span * t0, h1 = c.from + c.span * t1;
      const a = PX(c.rPx - H * sp.prof(t0), h0), b = PX(c.rPx + H * sp.prof(t1), h1);
      const a2 = PX(c.rPx + H * sp.prof(t0), h0), b2 = PX(c.rPx - H * sp.prof(t1), h1);
      hd += 'M' + pt(a.x, a.y) + 'L' + pt(b.x, b.y) + 'M' + pt(a2.x, a2.y) + 'L' + pt(b2.x, b2.y);
    }
    // "Pigmented lattice": black flecks of retinal pigment along the middle of the band.
    let pig = '';
    if (c.f.attrs && c.f.attrs.pigmented === true) {
      const specks = [], k = Math.max(3, Math.min(120, Math.round(L / 7)));
      for (let i = 0; i < k; i++) {
        const t = c.full ? i / k : 0.08 + (0.84 * (i + 0.5)) / k;
        specks.push(PX(c.rPx + (c.rnd() * 2 - 1) * H * sp.prof(t) * 0.5, c.from + c.span * t));
      }
      pig = dots(specks, ink('black'), 2);
    }
    return {
      body: '<path d="' + fpD(fp, 0) + '" fill="' + col + '" fill-opacity="0.06" fill-rule="evenodd" stroke="' + col + '" stroke-width="1.15" stroke-linejoin="round"/>' +
        '<path d="' + hd + '" fill="none" stroke="' + col + '" stroke-width="0.65" stroke-linecap="round"/>' + pig,
      fp, anchor: arcAnchor(c, H), obst: arcObst(c, H),
    };
  };

  G.snailtrack = function (c) {
    const H = Math.max(4.6, (c.rOut - c.rIn) / 2);
    const sp = spindle(c, H), col = STROKE(c);
    const fp = c.full ? { k: 'r', rIn: Math.max(0, c.rPx - H), rOut: c.rPx + H } : { k: 'p', pts: sp.pts };
    const L = c.rPx * c.span * (TAU / 12);
    const m = Math.max(6, Math.min(900, Math.round(L / 1.5)));
    const specks = [];
    for (let i = 0; i < m; i++) {
      const t = (i + 0.5) / m;
      specks.push(PX(c.rPx + (c.rnd() * 2 - 1) * H * sp.prof(t) * 0.78, c.from + c.span * t));
    }
    return {
      body: '<path d="' + fpD(fp, 0) + '" fill="none" fill-rule="evenodd" stroke="' + col + '" stroke-width="0.8" stroke-dasharray="2.6 1.6" stroke-linejoin="round"/>' +
        dots(specks, col, 1.25),
      fp, anchor: arcAnchor(c, H), obst: arcObst(c, H),
    };
  };

  function plainBand(c, H) {
    return c.full ? { k: 'r', rIn: Math.max(0, c.rPx - H), rOut: c.rPx + H } : { k: 'p', pts: capBandPts(c.from, c.span, c.rPx, H) };
  }

  G.outline_band = function (c) {
    const H = Math.max(4.6, (c.rOut - c.rIn) / 2);
    const fp = plainBand(c, H);
    return {
      body: '<path d="' + fpD(fp, 0) + '" fill="none" fill-rule="evenodd" stroke="' + STROKE(c) + '" stroke-width="1.2" stroke-linejoin="round"/>',
      fp, anchor: arcAnchor(c, H), obst: arcObst(c, H),
    };
  };

  G.cobblestone = function (c) {
    const H = Math.max(4.6, (c.rOut - c.rIn) / 2);
    const rc = clamp(H * 0.86, 3.2, 6.5);
    const L = c.rPx * c.span * (TAU / 12);
    const count = Math.max(2, Math.min(140, Math.floor(L / (rc * 2 + 1.2))));
    let body = '';
    for (let i = 0; i < count; i++) {
      const t = c.full ? i / count : (i + 0.5) / count;
      const p = PX(c.rPx + (c.rnd() * 2 - 1) * 1.1, c.from + c.span * t);
      body += '<circle cx="' + n(p.x) + '" cy="' + n(p.y) + '" r="' + n(rc * (0.82 + c.rnd() * 0.26)) + '" fill="' + MAIN(c) + '" fill-opacity="0.38" stroke="' + STROKE(c) + '" stroke-width="0.9"/>';
    }
    return { body, fp: plainBand(c, rc + 1.2), anchor: arcAnchor(c, rc + 1), obst: arcObst(c, rc + 1) };
  };

  G.line_arc = function (c) {
    const col = STROKE(c);
    const body = c.full
      ? '<circle cx="' + n(c.CX) + '" cy="' + n(c.CY) + '" r="' + n(c.rPx) + '" fill="none" stroke="' + col + '" stroke-width="1.7"/>'
      : '<path d="' + arcD(c.rPx, c.from, c.span) + '" fill="none" stroke="' + col + '" stroke-width="1.7" stroke-linecap="round"/>';
    return { body, fp: plainBand(c, 2.6), anchor: arcAnchor(c, 2.6), obst: arcObst(c, 2.6) };
  };

  G.laser = function (c) {
    const H = Math.max(4.6, (c.rOut - c.rIn) / 2);
    const rows = H >= 7.5 ? 3 : 2;
    const pts = [];
    for (let k = 0; k < rows; k++) {
      const rr = c.rPx + (rows === 1 ? 0 : -H * 0.62 + (k * H * 1.24) / (rows - 1));
      const L = rr * c.span * (TAU / 12);
      const m = Math.max(2, Math.min(500, Math.round(L / 6.2)));
      for (let i = 0; i < m; i++) {
        const t = (i + (k % 2 ? 0.5 : 0.08) + (c.rnd() - 0.5) * 0.16) / m;
        pts.push(PX(rr + (c.rnd() - 0.5) * 0.9, c.from + c.span * clamp(t, 0, 1)));
      }
    }
    return { body: ringedDots(pts, 4.1), fp: plainBand(c, H + 1.4), anchor: arcAnchor(c, H + 1), obst: arcObst(c, H + 1) };
  };

  G.buckle = function (c) {
    const H = Math.max(6.5, (c.rOut - c.rIn) / 2);
    const col = STROKE(c);
    const rLo = Math.max(1, c.rPx - H), rHi = c.rPx + H;
    // Square ends: a buckle is a strap, not a spindle.
    const fp = c.full ? { k: 'r', rIn: rLo, rOut: rHi } : { k: 'p', pts: bandPts(c.from, c.span, () => rHi, () => rLo, rHi) };
    let body = '<path d="' + fpD(fp, 0) + '" fill="' + col + '" fill-opacity="0.06" fill-rule="evenodd" stroke="none"/>';
    [[H, 1.2], [H / 3, 0.55], [-H / 3, 0.55], [-H, 1.2]].forEach(q => {
      const rr = Math.max(1, c.rPx + q[0]);
      body += c.full
        ? '<circle cx="' + n(c.CX) + '" cy="' + n(c.CY) + '" r="' + n(rr) + '" fill="none" stroke="' + col + '" stroke-width="' + q[1] + '"/>'
        : '<path d="' + arcD(rr, c.from, c.span) + '" fill="none" stroke="' + col + '" stroke-width="' + q[1] + '"/>';
    });
    if (!c.full) {
      [c.from, c.from + c.span].forEach(h => {
        const a = PX(rLo, h), b = PX(rHi, h);
        body += '<path d="M' + pt(a.x, a.y) + 'L' + pt(b.x, b.y) + '" stroke="' + col + '" stroke-width="1.2" stroke-linecap="round"/>';
      });
    }
    return { body, fp, anchor: arcAnchor(c, H), obst: arcObst(c, H) };
  };

  /* ── Sector lesions (detachment, schisis) ─────────────────────────────────
   * The anterior border is the ora from `from` clockwise to `to`; both ends sit exactly on the
   * meridians that were said. The posterior border never comes closer to the fovea than rIn:
   *   lobe   (narrow or deep) a rounded tongue whose apex touches rIn on the middle meridian;
   *   arch   (wide) a smooth curve that leaves the ora at each end and descends to rIn, flatter
   *          across the middle the wider the lesion, so it follows the rIn circle round the pole;
   *   wrap   (macula off) the border sweeps past the fovea, so the fovea lies inside.
   * Lobe or arch is decided by how sharp the arch's apex would be: a deep, narrow arch would end
   * in a point, so it becomes a lobe instead.
   * Returns the closed polygon, with pts[0..m] the ora arc. */
  function sectorShape(c, rO, rIn, wrap) {
    const m = steps(rO, c.span);
    const outer = [];
    for (let i = 0; i <= m; i++) outer.push(PX(rO, c.from + (c.span * i) / m));
    const A = outer[0], B = outer[m];
    const midH = c.from + c.span / 2, am = ang(midH);
    const t0 = { x: Math.cos(am), y: Math.sin(am) };              // clockwise tangent on the middle meridian
    const mix = (p, q, k) => ({ x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k });
    const H = (c.span / 2) * (TAU / 12);
    let edge, back;   // from B (ora at `to`) back to A (ora at `from`); back[i] faces outer[i]
    if (wrap) {
      const q = 0.13 * c.R;
      const Q = { x: c.CX - Math.sin(am) * q, y: c.CY + Math.cos(am) * q };
      const k = 0.24 * c.R * clamp((12 - c.span) / 6, 0.3, 1);
      const half = p => mix(p, { x: c.CX, y: c.CY }, 0.5);
      edge = bez(B, half(B), { x: Q.x + t0.x * k, y: Q.y + t0.y * k }, Q, 18)
        .concat(bez(Q, { x: Q.x - t0.x * k, y: Q.y - t0.y * k }, half(A), A, 18).slice(1));
      back = resampleN(edge.slice().reverse(), m + 1, false);
    } else {
      const depth = Math.max(0, rO - rIn);
      // Radius of curvature a parabolic arch would have at its apex, in pixels.
      const apexRho = depth > 0 ? (rIn * rIn * H * H) / (2 * depth) : Infinity;
      if (apexRho < 12) {
        // Lobe. Sides that kept to the meridians all the way down would close a deep, narrow
        // tongue to a point, so they lean apart a little (at most 20 degrees, never past parallel).
        const tilt = Math.min(H / 2, (20 * Math.PI) / 180);
        const P0 = PX(rIn, midH);
        const corner = (E, endH, sgn) => {
          const a1 = ang(endH) - sgn * tilt;
          const d = { x: -Math.sin(a1), y: Math.cos(a1) };
          const den = d.x * t0.y - d.y * t0.x;
          const u = Math.abs(den) > 1e-6 ? ((P0.x - E.x) * t0.y - (P0.y - E.y) * t0.x) / den : 0;
          return u > 0 ? { x: E.x + d.x * u, y: E.y + d.y * u } : P0;
        };
        const X1 = corner(A, c.from, -1), X2 = corner(B, c.from + c.span, 1);
        edge = bez(B, mix(B, X2, 0.6), mix(P0, X2, 0.56), P0, 18).concat(bez(P0, mix(P0, X1, 0.56), mix(A, X1, 0.6), A, 18).slice(1));
        back = resampleN(edge.slice().reverse(), m + 1, false);
      } else {
        // Arch: r(u) = rIn + depth·|u|^p on the meridian u (−1 at `from`, +1 at `to`), flatter
        // across the middle the wider the lesion. The ends land exactly on A and B.
        const p = 2 + Math.min(1.5, (H / (Math.PI / 2)) * 1.5);
        edge = [];
        for (let i = m; i >= 0; i--) {
          const u = Math.abs((2 * i) / m - 1);
          edge.push(i === m ? B : i === 0 ? A : PX(rIn + depth * Math.pow(u, p), c.from + (c.span * i) / m));
        }
        back = edge.slice().reverse();
      }
    }
    return { m, outer, edge, back, pts: outer.concat(edge.slice(1, -1)) };
  }
  /** A line inside a sector, the fraction q of the way from the ora to the posterior border. */
  function sectorInset(sh, q, t0, t1, wave, phase) {
    const m = sh.m, pts = [];
    if (sh.back.length !== m + 1) return pts;
    let run = 0, prev = null;
    for (let i = Math.ceil(m * t0); i <= Math.floor(m * t1); i++) {
      const o = sh.outer[i], e = sh.back[i];
      const p = { x: o.x + (e.x - o.x) * q, y: o.y + (e.y - o.y) * q };
      if (prev) run += dist(prev, p);
      prev = p;
      const L = dist(o, e) || 1, w = wave ? wave * Math.sin((run / 14) * TAU + phase) : 0;
      pts.push({ x: p.x + ((e.x - o.x) / L) * w, y: p.y + ((e.y - o.y) / L) * w });
    }
    return pts;
  }
  function sectorCue(sh) { return offsetSimple(sh.pts, 4).slice(sh.m + 2, sh.pts.length - 1); }
  function sectorAnchor(c) {
    const p = PX(c.rOut, c.full ? c.clock : c.from + c.span / 2);
    return { x: p.x, y: p.y, c: 2 };
  }

  G.schisis = function (c) {
    const col = STROKE(c);
    const rO = c.rOut, rI = Math.max(0, Math.min(c.rIn, rO - 8));
    if (c.full) {
      const fp = { k: 'r', rIn: rI, rOut: rO };
      return {
        body: '<path d="' + fpD(fp, 0) + '" fill="none" fill-rule="evenodd" stroke="' + col + '" stroke-width="1.3"/>' +
          '<circle cx="' + n(c.CX) + '" cy="' + n(c.CY) + '" r="' + n(rO - (rO - rI) * 0.68) + '" fill="none" stroke="' + col + '" stroke-width="0.6"/>',
        fp, anchor: sectorAnchor(c), obst: [], cue: null,
      };
    }
    const sh = sectorShape(c, rO, rI, false);
    // A second, finer line just inside the border: the smooth inner leaf of the split retina.
    const inner = sectorInset(sh, 0.72, 0.08, 0.92, 0, 0);
    return {
      body: '<path d="' + poly(sh.pts, true) + '" fill="none" stroke="' + col + '" stroke-width="1.35" stroke-linejoin="round"/>' +
        (inner.length > 2 ? '<path d="' + smooth(inner, false) + '" fill="none" stroke="' + col + '" stroke-width="0.6" stroke-linecap="round"/>' : ''),
      fp: { k: 'p', pts: sh.pts }, anchor: sectorAnchor(c), obst: [], cue: sectorCue(sh),
    };
  };

  /** A tractional detachment (def.local): a band of elevated retina between the resolver's rInner
   *  and rOuter across the clock hours that were said, not a sector out to the ora. Its long borders
   *  are drawn concave, pulled in toward the middle of the band as traction tents the retina (the
   *  opposite of the convex border of a rhegmatogenous detachment); its ends lie on the said meridians. */
  function tractionBand(c, paint, line, ph) {
    const rO = c.rOut, rI = Math.max(0, Math.min(c.rIn, rO - 8));
    const dip = (rO - rI) * 0.16;
    const outer = t => rO - dip * Math.sin(Math.PI * t);
    const inner = t => (rI > 2 ? rI + dip * Math.sin(Math.PI * t) : rI);
    const pts = bandPts(c.from, c.span, outer, inner, rO);
    let body = '<path d="' + poly(pts, true) + '"' + paint + '/>';
    [0.36, 0.66].forEach((q, i) => {
      body += line(wavy(t => inner(t) + (outer(t) - inner(t)) * q, c.from, c.span, 0.12, 0.88, 1.3, (rI + rO) / 2, ph + i * 1.7));
    });
    const mid = PX(outer(0.5), c.from + c.span / 2);
    return { body, fp: { k: 'p', pts }, anchor: { x: mid.x, y: mid.y, c: 2 }, obst: [] };
  }

  G.detachment = function (c) {
    const col = MAIN(c), st = STROKE(c);
    const rO = c.rOut;
    const paint = ' fill="' + col + '" fill-opacity="0.17" stroke="' + st + '" stroke-width="1.5" stroke-linejoin="round"';
    const line = d => '<path d="' + d + '" fill="none" stroke="' + st + '" stroke-width="0.7" stroke-opacity="0.75" stroke-linecap="round"/>';
    const ph = c.rnd() * TAU;
    if (c.def.local && !c.full) return tractionBand(c, paint, line, ph);
    const macOff = c.rIn < 0.03 * c.R;
    if (c.full) {
      // Total detachment: the whole retina out to the ora (a ring when the macula is still on).
      const rI = macOff ? 0 : Math.min(c.rIn, rO - 8);
      const fp = { k: 'r', rIn: rI, rOut: rO };
      let body = '<path d="' + fpD(fp, 0) + '" fill-rule="evenodd"' + paint + '/>';
      [0.3, 0.55, 0.79].forEach((q, i) => { const rr = rI + (rO - rI) * q; body += line(wavy(() => rr, 12, 12, 0, 1, 1.6, rr, ph + i)); });
      return { body, fp, anchor: sectorAnchor(c), obst: [], cue: null };
    }
    const sh = sectorShape(c, rO, Math.max(0, Math.min(c.rIn, rO - 8)), macOff);
    const depth = macOff ? rO : rO - Math.min(c.rIn, rO - 8);
    const fracs = macOff ? [0.24, 0.46, 0.7] : depth > 60 ? [0.28, 0.52, 0.76] : depth > 24 ? [0.36, 0.68] : [0.52];
    let body = '<path d="' + poly(sh.pts, true) + '"' + paint + '/>';
    fracs.forEach((q, i) => { const pts = sectorInset(sh, q, 0.1, 0.9, 1.5, ph + i * 1.7); if (pts.length > 2) body += line(smooth(pts, false)); });
    return { body, fp: { k: 'p', pts: sh.pts }, anchor: sectorAnchor(c), obst: [], cue: sectorCue(sh) };
  };

  G.dot = function (c) {
    const r = clamp(c.w * 0.3, 2.5, 5);
    return { body: '<circle cx="' + n(c.x) + '" cy="' + n(c.y) + '" r="' + n(r) + '" fill="' + MAIN(c) + '"/>', fp: fpCircle(c.x, c.y, r + 1) };
  };

  G.blob = function (c) {
    const rx = Math.max(c.w / 2, 4.5), ry = Math.max(c.h / 2, 4.5) * (c.h === c.w ? 0.86 : 1);
    const pts = blobPts(c.x, c.y, rx, ry, c.rnd, 9, 0.16);
    return {
      body: '<path d="' + smooth(pts, true) + '" fill="' + FILL(c) + '" fill-opacity="' + fillOp(c, 0.5) + '" stroke="' + STROKE(c) + '" stroke-width="1.2" stroke-linejoin="round"/>',
      fp: fpCircle(c.x, c.y, Math.max(rx, ry) * 1.12),
    };
  };

  G.blots = function (c) {
    const rad = Math.max(c.w / 2, 5.5);
    const count = countOf(c.f.attrs && c.f.attrs.count, clamp(Math.round(4 + rad / 4), 1, 14), 14);
    // Each blot is up to 5.8 px across, so the cluster spreads with the count: "numerous" reads as
    // many separate haemorrhages, not one lumpy blot.
    const spread = Math.max(rad * 0.72, Math.sqrt(count) * 3.8);
    const centres = scatter(c.x, c.y, spread, spread, count, c.rnd, 5.4);
    let body = '';
    centres.forEach(p => { body += '<circle cx="' + n(p.x) + '" cy="' + n(p.y) + '" r="' + n(1.3 + c.rnd() * 1.6) + '" fill="' + MAIN(c) + '"/>'; });
    return { body, fp: fpCircle(c.x, c.y, Math.max(rad + 1.5, spread + 4)) };
  };

  G.flame = function (c) {
    const len = Math.max(c.w, 11.5);
    let dx = c.x - c.disc.x, dy = c.y - c.disc.y, cx = c.x, cy = c.y;
    const d0 = Math.hypot(dx, dy);
    if (d0 < 5) {
      // Said to be at the disc: a splinter at the disc margin, pointing away from it.
      const said = c.f.loc && isNum(c.f.loc.clock) ? c.f.loc.clock : CH.geo.quadrantClock(c.eye, 'inferotemporal');
      const a = ang(fin(said, 6));
      dx = Math.sin(a); dy = -Math.cos(a);
      const off = CH.FUNDUS.DISC_RY * c.R * 0.8 + len * 0.5;
      cx = c.disc.x + dx * off; cy = c.disc.y + dy * off;
    } else { dx /= d0; dy /= d0; }
    const px = -dy, py = dx;
    const streak = (side, along, turn, L, wd) => {
      const ca = Math.cos(turn), sa = Math.sin(turn);
      const vx = dx * ca - dy * sa, vy = dx * sa + dy * ca;
      const ox = cx + px * side + dx * along, oy = cy + py * side + dy * along;
      const a = { x: ox - vx * L / 2, y: oy - vy * L / 2 }, b = { x: ox + vx * L / 2, y: oy + vy * L / 2 };
      const nx = -vy * wd * 2, ny = vx * wd * 2;
      return 'M' + pt(a.x, a.y) + 'Q' + pt(ox + nx, oy + ny) + ' ' + pt(b.x, b.y) + 'Q' + pt(ox - nx, oy - ny) + ' ' + pt(a.x, a.y) + 'Z';
    };
    const wd = clamp(len * 0.15, 1.6, 3.2);
    const d = streak(0, 0, 0, len, wd) + streak(wd * 1.9, len * 0.08, 0.17, len * 0.72, wd * 0.72) + streak(-wd * 1.9, -len * 0.06, -0.17, len * 0.72, wd * 0.72);
    return { body: '<path d="' + d + '" fill="' + MAIN(c) + '"/>', fp: fpCircle(cx, cy, len / 2 + 1) };
  };

  G.boat = function (c) {
    // Gravity sets the fluid level, so this glyph is never rotated: flat top is superior.
    const a = Math.max(c.w / 2, 6.5), b = a * 0.86, top = -b * 0.38;
    const x = c.x, y = c.y;
    const d = 'M' + pt(x - a, y + top) + 'L' + pt(x + a, y + top) + 'C' + pt(x + a, y + b * 0.5) + ' ' + pt(x + a * 0.56, y + b) + ' ' + pt(x, y + b) +
      'C' + pt(x - a * 0.56, y + b) + ' ' + pt(x - a, y + b * 0.5) + ' ' + pt(x - a, y + top) + 'Z';
    return {
      body: '<path d="' + d + '" fill="' + MAIN(c) + '" fill-opacity="0.82" stroke="' + MAIN(c) + '" stroke-width="1" stroke-linejoin="round"/>' +
        '<path d="M' + pt(x - a, y + top) + 'L' + pt(x + a, y + top) + '" stroke="' + MAIN(c) + '" stroke-width="1.8" stroke-linecap="round"/>',
      fp: fpCircle(x, y + (top + b) / 2, a * 1.08),
    };
  };

  function cloud(c, rx, ry, layers, op) {
    const col = MAIN(c), cs = [];
    const ph = c.rnd() * TAU, k = 10, jit = [];
    for (let i = 0; i < k; i++) jit.push(1 + (c.rnd() * 2 - 1) * 0.14);
    for (let j = 0; j < layers; j++) {
      const s = 1 - (j * 0.72) / layers;
      const pts = [];
      for (let i = 0; i < k; i++) { const a = ph + (i / k) * TAU; pts.push({ x: c.x + Math.cos(a) * rx * s * jit[i], y: c.y + Math.sin(a) * ry * s * jit[i] }); }
      cs.push('<path d="' + smooth(pts, true) + '" fill="' + col + '" fill-opacity="' + n(op) + '"/>');
    }
    return cs.join('');
  }

  G.haze = function (c) {
    const rx = Math.max(c.w / 2, 8), ry = Math.max(c.h / 2, 8) * (c.h === c.w ? 0.8 : 1);
    // "dense" vitreous haemorrhage is shaded darker than "mild" or "trace".
    const k = densityOf(c.f.attrs);
    let body = cloud(c, rx, ry, 5, 0.1 * k);
    // A few wisps so it reads as blood drifting in the gel, not a flat stain.
    for (let i = 0; i < 4; i++) {
      const y0 = c.y + (i - 1.5) * ry * 0.36, half = rx * (0.62 - Math.abs(i - 1.5) * 0.12);
      const pts = [];
      for (let j = 0; j <= 6; j++) pts.push({ x: c.x - half + (2 * half * j) / 6, y: y0 + Math.sin(j * 1.7 + i * 2 + c.rnd()) * 1.6 });
      body += '<path d="' + smooth(pts, false) + '" fill="none" stroke="' + MAIN(c) + '" stroke-width="0.8" stroke-opacity="' + n(Math.min(0.85, 0.5 * k)) + '" stroke-linecap="round"/>';
    }
    return { body, fp: fpCircle(c.x, c.y, Math.max(rx, ry) * 1.04) };
  };

  G.haze_dots = function (c) {
    const rx = Math.max(c.w / 2, 7), ry = Math.max(c.h / 2, 7) * (c.h === c.w ? 0.86 : 1);
    const k = densityOf(c.f.attrs);
    const count = clamp(Math.round(clamp(Math.round((rx * ry) / 9), 9, 60) * k), 5, 96);
    const pts = scatter(c.x, c.y, rx * 0.88, ry * 0.88, count, c.rnd, 2.6);
    const cut = Math.ceil(count * 0.6);
    return {
      body: cloud(c, rx, ry, 2, 0.07 * k) + dots(pts.slice(0, cut), MAIN(c), 1.5) + dots(pts.slice(cut), MAIN(c), 2.3),
      fp: fpCircle(c.x, c.y, Math.max(rx, ry) * 1.04),
    };
  };

  G.dots = function (c) {
    const rad = Math.max(c.w / 2, 5.5);
    const count = countOf(c.f.attrs && c.f.attrs.count, clamp(Math.round((rad * rad) / 7.5), 1, 48), 48);
    const pts = scatter(c.x, c.y, rad * 0.9, rad * 0.9, count, c.rnd, 2.8);
    const cut = Math.ceil(count * 0.55);
    return { body: dots(pts.slice(0, cut), MAIN(c), 1.9) + dots(pts.slice(cut), MAIN(c), 2.7), fp: fpCircle(c.x, c.y, rad + 1.5) };
  };

  G.fluffy = function (c) {
    const r = Math.max(c.w / 2, 5.5), col = MAIN(c), k = 7, ph = c.rnd() * TAU;
    let d = '';
    for (let i = 0; i <= k; i++) {
      const a = ph + (i / k) * TAU;
      const v = { x: c.x + Math.cos(a) * r * 0.8, y: c.y + Math.sin(a) * r * 0.8 };
      if (i === 0) { d = 'M' + pt(v.x, v.y); continue; }
      const am = a - TAU / k / 2, bump = r * (1.22 + c.rnd() * 0.16);
      d += 'Q' + pt(c.x + Math.cos(am) * bump, c.y + Math.sin(am) * bump) + ' ' + pt(v.x, v.y);
    }
    return {
      body: '<path d="' + d + 'Z" fill="' + col + '" fill-opacity="0.3" stroke="' + col + '" stroke-width="1" stroke-linejoin="round"/>' +
        '<circle cx="' + n(c.x) + '" cy="' + n(c.y) + '" r="' + n(r * 0.5) + '" fill="' + col + '" fill-opacity="0.3"/>',
      fp: fpCircle(c.x, c.y, r * 1.12),
    };
  };

  G.frond = function (c) {
    const L = Math.max(c.w, 11.5), col = STROKE(c);
    const atDisc = Math.hypot(c.x - c.disc.x, c.y - c.disc.y) < 4;
    const k = atDisc ? 10 : 6;
    const baseA = Math.atan2(c.uy, c.ux);
    const bx = atDisc ? c.x : c.x - c.ux * L * 0.45, by = atDisc ? c.y : c.y - c.uy * L * 0.45;
    let d = '';
    for (let i = 0; i < k; i++) {
      const a = atDisc ? (i / k) * TAU + c.rnd() * 0.3 : baseA + (i / (k - 1) - 0.5) * 1.95 + (c.rnd() - 0.5) * 0.12;
      const len = L * (atDisc ? 0.7 : 0.95) * (0.78 + c.rnd() * 0.3);
      const ph = c.rnd() * TAU, pts = [];
      for (let j = 0; j <= 5; j++) {
        const q = j / 5, along = (atDisc ? 1.5 : 0) + len * q, lat = Math.sin(j * 1.9 + ph) * 1.25 * q;
        pts.push({ x: bx + Math.cos(a) * along - Math.sin(a) * lat, y: by + Math.sin(a) * along + Math.cos(a) * lat });
      }
      d += smooth(pts, false);
    }
    return {
      body: '<path d="' + d + '" fill="none" stroke="' + col + '" stroke-width="0.8" stroke-linecap="round" stroke-linejoin="round"/>',
      fp: fpCircle(c.x, c.y, atDisc ? L * 0.74 : L * 0.62),
    };
  };

  G.prp = function (c) {
    const F = CH.FUNDUS, R = c.R, g = c.g;
    // The resolver keeps a said extent on a global lesion ("PRP from 4 to 8"); otherwise all round.
    const sect = !g.full && isNum(g.from) && isNum(g.span) && g.span > 0 && g.span < 12;
    const sFrom = sect ? g.from : 12, sSpan = sect ? g.span : 12;
    const keepOff = 0.105 * R, pts = [];
    // From the arcades to beyond the equator, sparing the macula and the disc.
    for (let rr = 0.335; rr <= 0.705; rr += 0.058) {
      const rp = rr * R, m = Math.round((TAU * rp) / 11.5), ph = c.rnd() * TAU;
      for (let j = 0; j < m; j++) {
        const a = ph + ((j + (c.rnd() - 0.5) * 0.45) / m) * TAU;
        const r2 = rp + (c.rnd() - 0.5) * 4.6;
        const p = { x: F.CX + r2 * Math.sin(a), y: F.CY - r2 * Math.cos(a) };
        if (dist(p, c.disc) < keepOff) continue;
        if (sect && CH.geo.span(sFrom, ((a / TAU) * 12)) > sSpan) continue;
        pts.push(p);
      }
    }
    const rIn = 0.31 * R, rOut = 0.73 * R;
    const fp = sect ? { k: 'p', pts: bandPts(sFrom, sSpan, () => rOut, () => rIn, rOut) } : { k: 'r', rIn, rOut };
    const placedAt = fin(c.g.r, 0) > 0.3;
    // The callout sits on the outer edge of the scars, in the clear strip short of the ora.
    const an = placedAt ? { x: c.x, y: c.y } : PX(rOut - 8, sect ? sFrom + sSpan / 2 : 1.5);
    return { body: ringedDots(pts, 3.5), fp, anchor: { x: an.x, y: an.y, c: 0 }, obst: [] };
  };

  G.stipple = function (c) {
    const rx = Math.max(c.w / 2, 5.5), ry = Math.max(c.h / 2, 5.5) * (c.h === c.w ? 0.84 : 1);
    const count = clamp(Math.round((rx * ry) / 3.2), 14, 70);
    const pts = scatter(c.x, c.y, rx * (0.85 + c.rnd() * 0.15), ry * (0.85 + c.rnd() * 0.15), count, c.rnd, 1.7);
    const cut = Math.ceil(count * 0.62);
    return { body: dots(pts.slice(0, cut), MAIN(c), 1.15) + dots(pts.slice(cut), MAIN(c), 2), fp: fpCircle(c.x, c.y, Math.max(rx, ry) + 1.5) };
  };

  G.scar = function (c) {
    const rx = Math.max(c.w / 2, 5.5), ry = Math.max(c.h / 2, 5.5) * (c.h === c.w ? 0.86 : 1);
    const pts = blobPts(c.x, c.y, rx, ry, c.rnd, 9, 0.2);
    const d = smooth(pts, true), black = ink('black');
    const pale = !c.fillKey || c.fillKey === 'black';
    let body = '<path d="' + d + '" fill="' + ink('paper') + '" stroke="none"/>';
    if (!pale) body += '<path d="' + d + '" fill="' + c.fill + '" fill-opacity="0.26" stroke="none"/>';
    body += '<path d="' + d + '" fill="none" stroke="' + (c.stroke || black) + '" stroke-width="1.5" stroke-linejoin="round"/>';
    if (pale) body += dots(scatter(c.x, c.y, rx * 0.5, ry * 0.5, 4, c.rnd, 2.5), black, 1.5);
    return { body, fp: fpCircle(c.x, c.y, Math.max(rx, ry) * 1.16) };
  };

  G.solid = function (c) {
    const rx = Math.max(c.w / 2, 4), ry = Math.max(c.h / 2, 4) * (c.h === c.w ? 0.8 : 1);
    return {
      body: local(c, '<ellipse cx="0" cy="0" rx="' + n(rx) + '" ry="' + n(ry) + '" fill="' + MAIN(c) + '" fill-opacity="' + fillOp(c, 0.8) + '" stroke="' + STROKE(c) + '" stroke-width="1.1"/>'),
      fp: fpCircle(c.x, c.y, Math.max(rx, ry) + 0.8),
    };
  };

  G.mass = function (c) {
    const rx = Math.max(c.w / 2, 8), ry = Math.max(c.h / 2, 8) * (c.h === c.w ? 0.84 : 1);
    const col = MAIN(c), x = n(c.x), y = n(c.y);
    return {
      body: '<ellipse cx="' + x + '" cy="' + y + '" rx="' + n(rx) + '" ry="' + n(ry) + '" fill="' + col + '" fill-opacity="0.62" stroke="' + STROKE(c) + '" stroke-width="2.3"/>' +
        '<ellipse cx="' + x + '" cy="' + y + '" rx="' + n(rx * 0.66) + '" ry="' + n(ry * 0.66) + '" fill="' + col + '" fill-opacity="0.3" stroke="' + STROKE(c) + '" stroke-width="0.6" stroke-opacity="0.55"/>' +
        '<ellipse cx="' + n(c.x - rx * 0.3) + '" cy="' + n(c.y - ry * 0.34) + '" rx="' + n(rx * 0.3) + '" ry="' + n(ry * 0.19) + '" fill="' + ink('paper') + '" fill-opacity="0.55" transform="rotate(-24 ' + pt(c.x - rx * 0.3, c.y - ry * 0.34) + ')"/>',
      fp: fpCircle(c.x, c.y, Math.max(rx, ry) + 1.4),
    };
  };

  G.wrinkle = function (c) {
    const r1 = Math.max(c.w / 2, 9), col = STROKE(c), k = 11;
    let d = '';
    const ph0 = c.rnd() * TAU;
    for (let i = 0; i < k; i++) {
      const a = ph0 + (i / k) * TAU + (c.rnd() - 0.5) * 0.18;
      const len = r1 * (0.82 + c.rnd() * 0.22), ph = c.rnd() * TAU, pts = [];
      for (let j = 0; j <= 5; j++) {
        const along = 2.6 + (len - 2.6) * (j / 5), lat = Math.sin(j * 2.1 + ph) * 1.15;
        pts.push({ x: c.x + Math.cos(a) * along - Math.sin(a) * lat, y: c.y + Math.sin(a) * along + Math.cos(a) * lat });
      }
      d += smooth(pts, false);
    }
    return { body: '<path d="' + d + '" fill="none" stroke="' + col + '" stroke-width="0.8" stroke-linecap="round"/>', fp: fpCircle(c.x, c.y, r1 + 1) };
  };

  G.ring_fill = function (c) {
    const r = Math.max(c.w / 2, 6);
    return {
      body: '<circle cx="' + n(c.x) + '" cy="' + n(c.y) + '" r="' + n(r) + '" fill="' + FILL(c) + '" fill-opacity="0.24" stroke="' + STROKE(c) + '" stroke-width="1.3"/>',
      fp: fpCircle(c.x, c.y, r + 0.8),
    };
  };

  G.weiss = function (c) {
    // Drawn just off the disc so the disc itself stays readable: below and nasal, clear of the
    // inferotemporal rim where a disc haemorrhage is usually charted.
    const atDisc = Math.hypot(c.x - c.disc.x, c.y - c.disc.y) < 4;
    const s = c.eye === 'OS' ? -1 : 1;
    const x = atDisc ? c.x + s * 0.034 * c.R : c.x, y = atDisc ? c.y + 0.066 * c.R : c.y;
    const pts = blobPts(x, y, 5.4, 4.5, c.rnd, 8, 0.1);
    return {
      body: '<path d="' + smooth(pts, true) + '" fill="none" stroke="' + STROKE(c) + '" stroke-width="1.6" stroke-linejoin="round"/>',
      fp: fpCircle(x, y, 6.6),
    };
  };

  /* ── Tamponade ────────────────────────────────────────────────────────── */
  /** A small word on the chart. The paper-coloured copy underneath keeps it legible over lines
   *  and hatching without relying on paint-order, which some image converters ignore. */
  function tagText(x, y, text, colour, anchor) {
    const at = ' x="' + n(x) + '" y="' + n(y) + '" font-size="8" font-weight="600" text-anchor="' + anchor + '"';
    return '<text' + at + ' fill="' + ink('paper') + '" stroke="' + ink('paper') + '" stroke-width="2.6" stroke-linejoin="round">' + esc(text) + '</text>' +
      '<text class="ch-tag"' + at + ' fill="' + colour + '">' + esc(text) + '</text>';
  }

  G.gas = function (c) {
    // Gas floats: the bubble fills the cavity from the top down to a horizontal meniscus.
    // The share that is filled is read off the vertical diameter, the way it is judged at the slit lamp.
    const col = STROKE(c), s = c.eye === 'OS' ? -1 : 1;
    const rB = Math.max(10, c.R * CH.FUNDUS.R_ORA - 4.5);
    // The fill is the resolver's: attrs.percent when it was said, else the catalogue default, which the
    // resolver reports in `assumed` (the legend then says "fill not stated"). A default is drawn with a
    // dashed meniscus and no number, so the chart and the legend always agree.
    const pc = clamp(isNum(c.g.percent) ? c.g.percent : fin(c.def.percent, 50), 0, 100);
    const said = isNum(c.g.percent) && !(Array.isArray(c.g.assumed) && c.g.assumed.indexOf('percent') >= 0) ? pc : null;
    const yM = c.CY - rB + (2 * rB * clamp(pc, 2, 100)) / 100;
    const dy = yM - c.CY;
    const half = Math.sqrt(Math.max(0, rB * rB - dy * dy));
    const whole = half < 2 && dy > 0;

    // Hatching: 45-degree lines clipped to the part of the circle above the meniscus.
    const step = 9.5, k0 = Math.ceil((-rB * Math.SQRT2) / step);
    let hd = '';
    for (let j = k0; j * step < rB * Math.SQRT2; j++) {
      const k = j * step, disc = 2 * rB * rB - k * k;
      if (disc <= 0) continue;
      const sum = c.CX + c.CY + k, q = Math.sqrt(disc);
      const x1 = Math.max(c.CX + (k - q) / 2, sum - yM), x2 = c.CX + (k + q) / 2;
      if (x2 - x1 > 1) hd += 'M' + pt(x1, sum - x1) + 'L' + pt(x2, sum - x2);
    }

    let fp, outline;
    if (whole) {
      fp = { k: 'r', rIn: 0, rOut: rB };
      outline = circleD(c.CX, c.CY, rB);
    } else {
      const aR = Math.atan2(half, -dy), m = Math.max(8, Math.ceil((2 * aR * rB) / 6)), pts = [];
      for (let i = 0; i <= m; i++) { const a = -aR + (2 * aR * i) / m; pts.push({ x: c.CX + rB * Math.sin(a), y: c.CY - rB * Math.cos(a) }); }
      fp = { k: 'p', pts };
      outline = poly(pts, false);
    }
    let body = '<path d="' + outline + (whole ? '' : 'Z') + '" fill="' + col + '" fill-opacity="0.05" stroke="none"/>';
    if (hd) body += '<path class="ch-hatch" d="' + hd + '" fill="none" stroke="' + col + '" stroke-width="0.6" stroke-opacity="0.34"/>';
    body += '<path d="' + outline + '" fill="none" stroke="' + col + '" stroke-width="0.8" stroke-opacity="0.6"/>';
    // The meniscus. Dashed when the fill was not said and the half-full default is drawn.
    if (!whole) {
      body += '<path class="ch-meniscus" d="M' + pt(c.CX - half, yM) + 'L' + pt(c.CX + half, yM) + '" fill="none" stroke="' + col + '" stroke-width="1.7" stroke-linecap="round"' +
        (said == null ? ' stroke-dasharray="5 3.5"' : '') + '/>';
    }
    // Label by the temporal end of the meniscus, clear of the disc; centred when the chord is short.
    const text = said == null ? 'gas' : 'gas ' + n(Math.round(pc)) + '%';
    let lx, ly, anchor;
    if (half < 46) { lx = c.CX; ly = dy < 0 ? yM + 11 : Math.min(yM - 6, c.CY + rB - 21); anchor = 'middle'; }
    else { lx = c.CX - s * (half - 9); ly = yM - 5; anchor = s === 1 ? 'start' : 'end'; }
    body += tagText(lx, ly, text, col, anchor);
    const an = whole ? { x: c.CX, y: c.CY + rB } : { x: c.CX + s * half, y: yM };
    const tw = text.length * 4.4, tx = anchor === 'middle' ? lx : lx + (anchor === 'start' ? tw / 2 : -tw / 2);
    return { body, fp, anchor: { x: an.x, y: an.y, c: 2 }, obst: [{ x: tx, y: ly - 3, r: tw / 2 }], cue: null };
  };

  G.oil = function (c) {
    // Silicone oil fills the whole cavity: a fine double outline just inside the ora, with the
    // word set into the line at 12 o'clock like the label on a map contour.
    const col = STROKE(c);
    const rO = c.R * CH.FUNDUS.R_ORA, r1 = Math.max(8, rO - 5), r2 = Math.max(4, rO - 8.5);
    const top = PX((r1 + r2) / 2, 12);
    return {
      body: '<circle cx="' + n(c.CX) + '" cy="' + n(c.CY) + '" r="' + n(r1) + '" fill="none" stroke="' + col + '" stroke-width="1"/>' +
        '<circle cx="' + n(c.CX) + '" cy="' + n(c.CY) + '" r="' + n(r2) + '" fill="none" stroke="' + col + '" stroke-width="0.6"/>' +
        tagText(top.x, top.y + 2.8, 'oil', col, 'middle'),
      fp: { k: 'r', rIn: r2 - 1, rOut: r1 + 1 },
      anchor: { x: top.x, y: top.y, c: 5 }, obst: [{ x: top.x, y: top.y, r: 9 }], cue: null,
    };
  };

  /** Unknown glyph key: a labelled dashed outline, so nothing is silently dropped. */
  function fallbackGlyph(c) {
    const r = clamp(c.w / 2, 6, 40);
    const label = esc(txt(c.def.abbr) || txt(c.def.label) || txt(c.f.type) || '?');
    return {
      body: '<circle cx="' + n(c.x) + '" cy="' + n(c.y) + '" r="' + n(r) + '" fill="' + ink('paper') + '" fill-opacity="0.6" stroke="' + STROKE(c) + '" stroke-width="1.1" stroke-dasharray="3 2"/>' +
        '<text x="' + n(c.x) + '" y="' + n(c.y + r + 7.5) + '" font-size="6.5" text-anchor="middle" fill="' + ink('black') + '">' + label + '</text>',
      fp: fpCircle(c.x, c.y, r + 1),
    };
  }

  fundus.glyphs = Object.keys(G);

  /* ── Base chart ───────────────────────────────────────────────────────── */
  // Vessels in unit space for the right eye (disc on the right); x flips for the left eye.
  // Each entry: [kind, start, ...cubic segments]; the inferior set is the superior set mirrored.
  const VESSELS_SUP = [
    ['v', [0.203, -0.03], [0.19, -0.15, 0.11, -0.262, -0.02, -0.274], [-0.17, -0.288, -0.30, -0.235, -0.43, -0.2], [-0.48, -0.186, -0.52, -0.188, -0.56, -0.2]],
    ['a', [0.209, -0.03], [0.222, -0.14, 0.14, -0.232, 0.0, -0.246], [-0.15, -0.26, -0.27, -0.275, -0.40, -0.3], [-0.44, -0.308, -0.47, -0.322, -0.5, -0.345]],
    ['v', [0.068, -0.248], [0.05, -0.33, -0.02, -0.41, -0.1, -0.49]],
    ['a', [0.162, -0.174], [0.19, -0.27, 0.17, -0.36, 0.13, -0.45]],
    ['a', [-0.128, -0.259], [-0.13, -0.21, -0.11, -0.16, -0.08, -0.125]],
    ['v', [0.212, -0.035], [0.232, -0.11, 0.3, -0.17, 0.4, -0.215]],
    ['a', [0.218, -0.03], [0.26, -0.085, 0.34, -0.12, 0.43, -0.14]],
  ];
  function vesselD(kind, s) {
    const F = CH.FUNDUS;
    const P = (x, y) => pt(F.CX + s * x * F.R, F.CY + y * F.R);
    let d = '';
    [1, -1].forEach(v => {
      const Y = y => (v === 1 ? y : 2 * F.DISC_Y - y);
      VESSELS_SUP.forEach(seg => {
        if (seg[0] !== kind) return;
        d += 'M' + P(seg[1][0], Y(seg[1][1]));
        for (let i = 2; i < seg.length; i++) { const q = seg[i]; d += 'C' + P(q[0], Y(q[1])) + ' ' + P(q[2], Y(q[3])) + ' ' + P(q[4], Y(q[5])); }
      });
    });
    return d;
  }
  function cupRatio(exam) {
    const raw = exam && exam.fundus ? exam.fundus.cdr : null;
    const m = raw == null ? null : /\d*\.?\d+/.exec(String(raw));
    const v = m ? parseFloat(m[0]) : NaN;
    return clamp(isFinite(v) ? v : 0.3, 0.1, 0.95);
  }

  function base(eye, exam) {
    const F = CH.FUNDUS, CX = F.CX, CY = F.CY, R = F.R;
    const s = eye === 'OS' ? -1 : 1;
    const line = ink('line'), faint = ink('faint'), black = ink('black'), paper = ink('paper');
    const VB = F.VIEWBOX || [0, 0, 440, 440];
    let o = '<g class="ch-base" font-family="' + FONT + '">';
    o += '<rect x="' + n(VB[0] + 1) + '" y="' + n(VB[1] + 1) + '" width="' + n(VB[2] - 2) + '" height="' + n(VB[3] - 2) + '" rx="14" fill="' + paper + '" stroke="' + faint + '" stroke-width="1"/>';

    // Clock-hour meridians, equator to the anterior limit of the pars plana.
    let rd = '';
    for (let h = 1; h <= 12; h++) { const a = PX(R * F.R_EQ, h), b = PX(R * F.R_PP, h); rd += 'M' + pt(a.x, a.y) + 'L' + pt(b.x, b.y); }
    o += '<path d="' + rd + '" fill="none" stroke="' + line + '" stroke-width="0.5" stroke-opacity="0.6"/>';
    o += '<circle cx="' + CX + '" cy="' + CY + '" r="' + n(R * F.R_EQ) + '" fill="none" stroke="' + line + '" stroke-width="0.8"/>';
    // Ora serrata: finely scalloped, teeth pointing anteriorly.
    const rOra = R * F.R_ORA, teeth = 72;
    let od = '';
    for (let i = 0; i <= teeth; i++) {
      const v = PX(rOra, (i / teeth) * 12);
      if (i === 0) { od = 'M' + pt(v.x, v.y); continue; }
      const q = PX(rOra - 3.4, ((i - 0.5) / teeth) * 12);
      od += 'Q' + pt(q.x, q.y) + ' ' + pt(v.x, v.y);
    }
    o += '<path d="' + od + 'Z" fill="none" stroke="' + line + '" stroke-width="1.05" stroke-linejoin="round"/>';
    o += '<circle cx="' + CX + '" cy="' + CY + '" r="' + n(R * F.R_PP) + '" fill="none" stroke="' + line + '" stroke-width="1.1"/>';

    for (let h = 1; h <= 12; h++) {
      const p = PX(R + 12.5, h);
      o += '<text x="' + n(p.x) + '" y="' + n(p.y + 3.3) + '" font-size="9.5" text-anchor="middle" fill="' + line + '">' + ROMAN[h % 12] + '</text>';
    }
    // Ring names, tucked between the 5 and 6 o'clock meridians. The ora is named just outside its
    // line: the strip inside it is where gas, oil and peripheral lesions are drawn.
    [['equator', R * F.R_EQ - 5], ['ora serrata', rOra + 6.5], ['pars plana', R * F.R_PP - 8]].forEach(q => {
      const p = PX(q[1], 5.5);
      o += '<text x="' + n(p.x) + '" y="' + n(p.y + 2) + '" font-size="6" letter-spacing="0.3" text-anchor="middle" fill="' + line + '" fill-opacity="0.8" transform="rotate(-15 ' + pt(p.x, p.y) + ')">' + q[0] + '</text>';
    });

    // Disc and cup.
    const d = discPx(eye), rx = F.DISC_RX * R, ry = F.DISC_RY * R, cdr = cupRatio(exam);
    o += '<ellipse class="ch-disc" cx="' + n(d.x) + '" cy="' + n(d.y) + '" rx="' + n(rx) + '" ry="' + n(ry) + '" fill="' + paper + '" stroke="none"/>';
    o += '<ellipse cx="' + n(d.x) + '" cy="' + n(d.y) + '" rx="' + n(rx) + '" ry="' + n(ry) + '" fill="' + ink('orange') + '" fill-opacity="0.3" stroke="' + line + '" stroke-width="0.9"/>';
    o += '<ellipse class="ch-cup" cx="' + n(d.x) + '" cy="' + n(d.y) + '" rx="' + n(rx * cdr) + '" ry="' + n(ry * cdr) + '" fill="' + paper + '" stroke="' + line + '" stroke-width="0.5" stroke-opacity="0.7"/>';

    // Arcades: thin red arteriole, slightly thicker blue venule, kept faint.
    o += '<path d="' + vesselD('v', s) + '" fill="none" stroke="' + ink('blue') + '" stroke-width="1.35" stroke-opacity="0.34" stroke-linecap="round"/>';
    o += '<path d="' + vesselD('a', s) + '" fill="none" stroke="' + ink('red') + '" stroke-width="0.9" stroke-opacity="0.42" stroke-linecap="round"/>';

    // Fovea.
    o += '<circle cx="' + CX + '" cy="' + CY + '" r="3.6" fill="none" stroke="' + line + '" stroke-width="0.5" stroke-opacity="0.55"/>';
    o += '<circle class="ch-fovea" cx="' + CX + '" cy="' + CY + '" r="1.3" fill="' + line + '"/>';

    // Eye label and nasal / temporal markers.
    const x0 = VB[0] + 14, x1 = VB[0] + VB[2] - 14, yb = VB[1] + VB[3] - 14;
    o += '<text class="ch-eye" x="' + n(x0) + '" y="' + n(VB[1] + 28) + '" font-size="17" font-weight="700" fill="' + black + '">' + eye + '</text>';
    o += '<text x="' + n(x0) + '" y="' + n(VB[1] + 39) + '" font-size="7.5" fill="' + line + '">' + (eye === 'OS' ? 'left' : 'right') + ' eye</text>';
    const side = (letter, word, onRight) => {
      const anchor = onRight ? 'end' : 'start', x = onRight ? x1 : x0;
      return '<text x="' + n(x) + '" y="' + n(yb) + '" text-anchor="' + anchor + '" fill="' + line + '">' +
        (onRight ? '<tspan font-size="7">' + word + ' </tspan>' : '') +
        '<tspan class="ch-side" font-size="12" font-weight="700" fill="' + black + '">' + letter + '</tspan>' +
        (onRight ? '' : '<tspan font-size="7"> ' + word + '</tspan>') + '</text>';
    };
    o += side('N', 'nasal', s === 1) + side('T', 'temporal', s !== 1);
    return o + '</g>';
  }

  /* ── Number callouts ──────────────────────────────────────────────────── */
  function placeCallouts(items, eye) {
    const F = CH.FUNDUS, VB = F.VIEWBOX || [0, 0, 440, 440];
    const s = eye === 'OS' ? -1 : 1;
    const obst = [];
    const d = discPx(eye);
    obst.push({ x: d.x, y: d.y, r: 9, own: -1 }, { x: F.CX, y: F.CY, r: 4, own: -1 });
    for (let h = 1; h <= 12; h++) { const p = PX(F.R + 12.5, h); obst.push({ x: p.x, y: p.y, r: 8, own: -1 }); }
    obst.push({ x: VB[0] + 26, y: VB[1] + 28, r: 22, own: -1 });
    items.forEach((it, i) => it.obst.forEach(q => obst.push({ x: q.x, y: q.y, r: q.r, own: i })));

    const loY = VB[1] + 10.5, hiY = VB[1] + VB[3] - 10.5;
    const turns = [0, 40, -40, 80, -80, 125, -125, 180];
    const placed = [];
    items.forEach(it => {
      const a = it.anchor, hw = calloutHalfWidth(it.label);
      const loX = VB[0] + 4 + hw, hiX = VB[0] + VB[2] - 4 - hw;
      const bx = a.x - F.CX, by = a.y - F.CY;
      // Outward from the fovea; for a macular lesion, up and temporal (away from the disc).
      const baseA = Math.hypot(bx, by) < 3 ? Math.atan2(-0.64, -s * 0.77) : Math.atan2(by, bx);
      let best = null;
      [a.c + 9.5, a.c + 17, a.c + 25].forEach((dd, di) => {
        turns.forEach((turn, ti) => {
          const A = baseA + (turn * Math.PI) / 180;
          const p = { x: a.x + Math.cos(A) * dd, y: a.y + Math.sin(A) * dd };
          if (p.x < loX || p.x > hiX || p.y < loY || p.y > hiY) return;
          let score = di * 3 + ti * 0.3;
          const rc = Math.hypot(p.x - F.CX, p.y - F.CY);
          if (Math.abs(rc - F.R) < 7.5) score += 1.5;            // sitting on the outer circle
          for (let k = 0; k < obst.length; k++) {
            const gap = Math.hypot(p.x - obst[k].x, p.y - obst[k].y) - (obst[k].r + 7.5);
            if (gap < 0) score += 4 - gap * 1.2;
          }
          for (let k = 0; k < placed.length; k++) {
            // Two callouts clear each other by their own half-widths (a pill is wider than a circle)
            // plus a visible gap, so two numbers never read as one blob.
            const gap = Math.hypot(p.x - placed[k].x, p.y - placed[k].y) - (hw + placed[k].hw + CALLOUT_GAP);
            if (gap < 0) score += 9 - gap * 2;
          }
          if (!best || score < best.score) best = { x: p.x, y: p.y, score };
        });
      });
      if (!best) best = { x: clamp(a.x, loX, Math.max(loX, hiX)), y: clamp(a.y, loY, hiY), score: 0 };
      it.call = best;
      placed.push({ x: best.x, y: best.y, hw });
    });
  }

  /** Rough width of bold callout text in px: digits are narrow, capitals and symbols such as ½ wide. */
  function textWidth(label, size) {
    let em = 0;
    for (const ch of label) em += /[0-9]/.test(ch) ? 0.6 : /[a-z]/.test(ch) ? 0.6 : /[A-Z]/.test(ch) ? 0.7 : /[\s.,:'-]/.test(ch) ? 0.34 : 1;
    return em * size;
  }
  const CALLOUT_R = 6.4;
  const CALLOUT_GAP = 3.2;   // clear space between two callouts, outside their 0.9 px rings
  function calloutFont(label) { return label.length > 1 ? 7.4 : 8.2; }
  /** A circle while the text fits inside it with a margin (one or two digits, "2a"), otherwise a pill
   *  as wide as the text: two capitals such as "RD" would touch the ring of a circle. */
  function calloutRound(label) { return label.length <= 2 && textWidth(label, calloutFont(label)) <= 2 * CALLOUT_R - 3.4; }
  function calloutHalfWidth(label) {
    return calloutRound(label) ? CALLOUT_R : clamp((textWidth(label, calloutFont(label)) + 7) / 2, CALLOUT_R + 1.4, 30);
  }

  function calloutSvg(it, selected) {
    const a = it.anchor, p = it.call, label = it.label;
    const black = ink('black'), paper = ink('paper');
    // data-for names the finding, so a click on the number selects it like a click on the lesion.
    let o = '<g class="ch-num" data-for="' + esc(txt(it.f.id)) + '">';
    const dd = Math.hypot(p.x - a.x, p.y - a.y);
    if (dd > a.c + 12 && dd > 0) {
      const ux = (p.x - a.x) / dd, uy = (p.y - a.y) / dd;
      o += '<path d="M' + pt(a.x + ux * (a.c + 1), a.y + uy * (a.c + 1)) + 'L' + pt(p.x - ux * 6.5, p.y - uy * 6.5) + '" stroke="' + ink('line') + '" stroke-width="0.6"/>';
    }
    const fillC = selected ? black : paper, textC = selected ? paper : black;
    if (calloutRound(label)) {
      o += '<circle cx="' + n(p.x) + '" cy="' + n(p.y) + '" r="' + CALLOUT_R + '" fill="' + fillC + '" stroke="' + black + '" stroke-width="0.9"/>';
    } else {
      const wpx = calloutHalfWidth(label) * 2;
      o += '<rect x="' + n(p.x - wpx / 2) + '" y="' + n(p.y - 6.4) + '" width="' + n(wpx) + '" height="12.8" rx="6.4" fill="' + fillC + '" stroke="' + black + '" stroke-width="0.9"/>';
    }
    o += '<text x="' + n(p.x) + '" y="' + n(p.y + 2.75) + '" font-size="' + calloutFont(label) + '" font-weight="700" text-anchor="middle" fill="' + textC + '">' + esc(label) + '</text>';
    return o + '</g>';
  }

  /* ── One finding ──────────────────────────────────────────────────────── */
  function layerOf(def, glyph) {
    if (glyph === 'gas' || glyph === 'oil') return -1;      // the tamponade is the medium everything else is seen through
    if (glyph === 'prp' || glyph === 'buckle' || def.geom === 'sector') return 0;
    if (def.geom === 'global' || glyph === 'haze' || glyph === 'haze_dots') return 1;
    if (def.geom === 'arc') return 2;
    return 3;
  }

  function buildItem(f, order, eye, labels) {
    const def = (CH.lesions && CH.lesions[f.type]) || null;
    let g = null;
    try { g = CH.geo.resolveFundus(f); } catch (e) { g = null; }
    if (!g || g.placed === false || !isNum(g.x) || !isNum(g.y)) return null;
    const c = makeCtx(f, def, g, eye);
    const glyph = def && def.glyph;
    const fn = glyph && Object.prototype.hasOwnProperty.call(G, glyph) ? G[glyph] : fallbackGlyph;
    const res = fn(c);
    const fp = res.fp;
    const said = labels && f.id != null ? labels[f.id] : null;
    // A treated lesion carries a ring of laser dots; the callout and its neighbours keep clear of it.
    const ring = f.attrs && f.attrs.status === 'sealed' ? SEAL_PAD + 2 : 0;
    const anchor = res.anchor || { x: fp.x, y: fp.y, c: fp.r };
    let label = txt(said) || String(order + 1);
    if (label.length > 9) label = label.slice(0, 8) + '\u2026';
    return {
      f, c, res, fp, order, label,
      anchor: { x: anchor.x, y: anchor.y, c: anchor.c + ring },
      obst: (res.obst || (fp.k === 'c' ? [{ x: fp.x, y: fp.y, r: fp.r }] : [])).map(q => ({ x: q.x, y: q.y, r: q.r + ring })),
      layer: layerOf(c.def, glyph),
      assumed: Array.isArray(g.assumed) ? g.assumed.filter(a => typeof a === 'string') : [],
    };
  }

  function itemSvg(it, selected) {
    const f = it.f, c = it.c, fp = it.fp, attrs = f.attrs || {};
    const grey = ink('line'), blue = ink('blue');
    let o = '<g class="ch-f" data-id="' + esc(txt(f.id)) + '" data-type="' + esc(txt(f.type)) + '" data-assumed="' + esc(it.assumed.join(',')) + '">';
    const name = txt(c.def.label) || txt(f.type);
    if (name) o += '<title>' + esc(name) + '</title>';

    let under = '';
    if (attrs.srf === true) {
      under += '<path class="ch-srf" d="' + fpD(fp, 4.5) + '" fill="' + blue + '" fill-opacity="0.1" fill-rule="evenodd" stroke="' + blue + '" stroke-width="0.9"/>';
    }
    let cue = '';
    if (it.assumed.indexOf('zone') >= 0 || it.assumed.indexOf('clock') >= 0) {
      // The doctor did not say where: a thin grey dashed outline flags the defaulted position.
      const cd = it.res.cue ? poly(it.res.cue, false) : it.res.cue === null ? '' : fpD(fp, fp.k === 'c' ? 5.5 : 4);
      if (cd) cue = '<path class="ch-assumed" d="' + cd + '" fill="none" fill-rule="evenodd" stroke="' + grey + '" stroke-width="0.6" stroke-opacity="0.8" stroke-dasharray="2.6 2.4"/>';
    }
    const resolved = attrs.status === 'resolved';
    o += cue + '<g class="ch-body"' + (resolved ? ' opacity="0.3"' : '') + '>' + under + it.res.body + '</g>';
    if (resolved) {
      o += '<path class="ch-resolved" d="' + fpD(fp, 1.5) + '" fill="none" fill-rule="evenodd" stroke="' + STROKE(c) + '" stroke-width="0.9" stroke-opacity="0.85" stroke-dasharray="3 2.2"/>';
    }
    if (attrs.status === 'sealed') {
      o += '<g class="ch-sealed">' + ringedDots(fpDots(fp, SEAL_PAD, 5.6), 3.3) + '</g>';
    }
    if (selected) {
      const hd = fpD(fp, 6.5), or = ink('orange');
      o += '<g class="ch-halo" fill="none" fill-rule="evenodd" stroke="' + or + '" stroke-linejoin="round">' +
        '<path d="' + hd + '" stroke-width="6.5" stroke-opacity="0.24"/><path d="' + hd + '" stroke-width="1.8"/></g>';
    }
    const pad = fp.k === 'c' ? Math.max(5, 11 - fp.r) : 4;
    o += '<path class="ch-hit" d="' + fpD(fp, pad) + '" fill="transparent" fill-opacity="0" fill-rule="evenodd" stroke="none" pointer-events="all"/>';
    o += calloutSvg(it, selected);
    return o + '</g>';
  }

  /* ── Public ───────────────────────────────────────────────────────────── */
  fundus.svg = function (opts) {
    opts = opts || {};
    const eye = opts.eye === 'OS' ? 'OS' : 'OD';
    const all = Array.isArray(opts.findings) ? opts.findings : [];
    // Exactly the findings the app lists and numbers for this chart: this eye, chart 'fundus'.
    const mine = all.filter(f => f && typeof f === 'object' && f.eye === eye && f.chart === 'fundus');
    const labels = opts.labels && typeof opts.labels === 'object' ? opts.labels : null;
    const sel = opts.selectedId != null && opts.selectedId !== '' ? String(opts.selectedId) : null;

    const items = [];
    mine.forEach((f, i) => { const it = buildItem(f, i, eye, labels); if (it) items.push(it); });
    placeCallouts(items, eye);

    // Wide translucent things first, small lesions last, so the small ones stay visible and easy to grab.
    items.forEach(it => { it.area = fpArea(it.fp); });
    const drawn = items.slice().sort((a, b) => a.layer - b.layer || b.area - a.area || a.order - b.order);
    let o = base(eye, opts.exam);
    o += '<g class="ch-findings" font-family="' + FONT + '">';
    drawn.forEach(it => { o += itemSvg(it, sel !== null && it.f.id != null && String(it.f.id) === sel); });
    return o + '</g>';
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = CH;
})(typeof window !== 'undefined' ? window : globalThis);
