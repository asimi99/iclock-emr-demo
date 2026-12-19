/* iClock — words out.
 * Turns the structured record back into language: one-line finding
 * descriptions, the spoken read-back, the note that is pasted into the
 * chart, the letter to the referring doctor, and the booking request. */
(function (root) {
  'use strict';
  const CH = (root.CH = root.CH || {});
  const geo = CH.geo;
  const S = (CH.summary = {});

  S.eyeName = eye => (eye === 'OD' ? 'right eye' : eye === 'OS' ? 'left eye' : 'both eyes');
  const cap = s => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
  const num = n => String(Math.round(n * 100) / 100);

  function unitLabel(u) { return u === 'DD' ? 'DD' : u === 'ch' ? 'clock hours' : 'mm'; }

  S.sizeText = function (f) {
    const z = f.size;
    if (!z || z.w == null) return '';
    const def = CH.lesions[f.type] || {};
    if (def.geom === 'level') return num(z.w) + ' mm';
    if (z.h != null && z.h !== z.w) return num(z.w) + ' × ' + num(z.h) + ' ' + unitLabel(z.unit);
    if (z.unit === 'ch') return num(z.w) + (z.w === 1 ? ' clock hour' : ' clock hours');
    return num(z.w) + ' ' + unitLabel(z.unit);
  };

  S.locText = function (f) {
    const loc = f.loc || {};
    const parts = [];
    if (loc.full) parts.push('360°');
    else if (loc.clockFrom != null && loc.clockTo != null) parts.push('from ' + geo.fmtClock(loc.clockFrom) + ' to ' + geo.fmtClock(loc.clockTo));
    else if (loc.quadrant) parts.push(loc.quadrant);
    else if (loc.clock != null) parts.push('at ' + geo.fmtClock(loc.clock));

    const ref = loc.ref;
    if (ref && ref.landmark) {
      const d = ref.dist != null ? num(ref.dist) + ' ' + unitLabel(ref.unit) + ' ' : '';
      if (ref.landmark === 'limbus') parts.push(d + (ref.dir === 'outside' || ref.dir === 'posterior' ? 'posterior to the limbus' : 'from the limbus'));
      else if (ref.landmark === 'ora' || ref.landmark === 'equator') parts.push(d + (ref.dir === 'anterior' ? 'anterior' : 'posterior') + ' to the ' + ref.landmark);
      else {
        const dir = typeof ref.dir === 'number' ? geo.clockQuadrant(f.eye, ref.dir) + ' to' : 'from';
        parts.push(d + dir + ' the ' + ref.landmark);
        if (loc.quadrant && typeof ref.dir === 'number') parts.shift();
      }
    } else if (loc.zone && CH.zones[f.chart] && CH.zones[f.chart][loc.zone]) {
      parts.push(CH.zones[f.chart][loc.zone].label);
    } else if (typeof loc.r === 'number') {
      const z = geo.nearestZone(f.chart, loc.r);
      if (z) parts.push(CH.zones[f.chart][z].label);
    } else if (loc.at) parts.push('at the ' + loc.at);
    return parts.join(', ');
  };

  S.attrText = function (f) {
    const a = f.attrs || {};
    const out = [];
    if (a.maculaOn === true) out.push('macula on');
    if (a.maculaOn === false) out.push('macula off');
    if (a.grade) out.push(a.grade);
    if (a.severity) out.push(a.severity);
    if (a.count && a.count !== 'single') out.push(String(a.count));
    if (a.depth) out.push(a.depth);
    if (a.bullous) out.push('bullous');
    if (a.shallow) out.push('shallow');
    if (a.elevated) out.push('elevated');
    if (a.flat) out.push('flat');
    if (a.pigmented) out.push('pigmented');
    if (a.age) out.push(a.age);
    if (a.chronic) out.push('chronic');
    if (a.srf) out.push('with subretinal fluid');
    if (a.traction) out.push('with traction');
    return out.join(', ');
  };

  /** "Horseshoe tear at 11:00, anterior to the equator, 0.5 DD, with subretinal fluid — sealed" */
  S.describe = function (f, opts) {
    const def = CH.lesions[f.type] || { label: f.type };
    const bits = [def.label];
    const loc = S.locText(f);
    if (loc) bits[0] += ' ' + loc;
    const size = S.sizeText(f);
    if (size) bits.push(size);
    const attrs = S.attrText(f);
    if (attrs) bits.push(attrs);
    if (f.note) bits.push(f.note);
    let s = bits.join(', ');
    if (f.attrs && f.attrs.status && CH.statuses[f.attrs.status]) s += ' — ' + CH.statuses[f.attrs.status].label;
    if (opts && opts.withEye) s = f.eye + ': ' + s;
    return s;
  };

  /** Short spoken confirmation for the read-back. */
  S.speak = function (result) {
    if (!result) return '';
    if (result.kind === 'finding' && result.finding) {
      const f = result.finding;
      const def = CH.lesions[f.type] || { label: f.type };
      const loc = f.loc || {};
      let where = '';
      if (loc.full) where = 'three sixty';
      else if (loc.clockFrom != null && loc.clockTo != null) where = spokenClock(loc.clockFrom) + ' to ' + spokenClock(loc.clockTo);
      else if (loc.quadrant) where = loc.quadrant;
      else if (loc.clock != null) where = spokenClock(loc.clock) + " o'clock";
      const a = f.attrs || {};
      const tail = a.maculaOn === true ? ', macula on' : a.maculaOn === false ? ', macula off' : '';
      return S.eyeName(f.eye).replace(' eye', '') + ', ' + def.label.toLowerCase() + (where ? ', ' + where : ', location not given') + tail;
    }
    if (result.kind === 'field') return (result.eye ? S.eyeName(result.eye).replace(' eye', '') + ' ' : '') + result.spoken;
    if (result.kind === 'update' || result.kind === 'command' || result.kind === 'macro') return result.label;
    return '';
  };
  function spokenClock(h) {
    h = geo.normClock(h);
    const H = Math.floor(h + 1e-6) || 12;
    const m = Math.round((h - Math.floor(h + 1e-6)) * 60);
    return m ? H + ' ' + m : String(H);
  }

  /* ── Follow-up → booking request ────────────────────────────────────────── */
  S.parseInterval = function (text) {
    if (!text) return null;
    const m = String(text).toLowerCase().match(/(\d+(?:\.\d+)?)\s*(day|week|wk|month|mo|year|yr)s?/);
    if (!m) return null;
    const n = parseFloat(m[1]);
    const u = m[2];
    const days = u.startsWith('d') ? n : u.startsWith('w') ? n * 7 : u.startsWith('m') ? n * 30.4375 : n * 365.25;
    const unit = u.startsWith('d') ? 'day' : u.startsWith('w') ? 'week' : u.startsWith('m') ? 'month' : 'year';
    return { n, unit, days: Math.round(days), label: num(n) + ' ' + unit + (n === 1 ? '' : 's') };
  };
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  S.fmtDate = function (d) { return d.getDate() + ' ' + MONTHS[d.getMonth()] + ' ' + d.getFullYear(); };
  S.addDays = function (d, days) { const x = new Date(d.getTime()); x.setDate(x.getDate() + days); return x; };
  function mondayOf(d) { const x = new Date(d.getTime()); const wd = (x.getDay() + 6) % 7; x.setDate(x.getDate() - wd); return x; }

  /**
   * What the front desk needs: when to book and why.
   * Uses the follow-up interval; falls back to the shortest injection interval.
   */
  S.booking = function (record, today) {
    today = today || new Date();
    let iv = S.parseInterval(record.followUp);
    let source = 'follow-up';
    if (!iv) {
      ['OD', 'OS'].forEach(eye => {
        const x = S.parseInterval(record.eyes[eye].inj.interval);
        if (x && (!iv || x.days < iv.days)) { iv = x; source = 'injection interval'; }
      });
    }
    if (!iv) return null;
    const target = S.addDays(today, iv.days);
    const reasons = [];
    ['OD', 'OS'].forEach(eye => {
      const inj = record.eyes[eye].inj;
      if (inj.drug) {
        const next = inj.number && /^\d+$/.test(inj.number) ? ' (#' + (parseInt(inj.number, 10) + 1) + ')' : '';
        reasons.push(inj.drug.replace(/\s*\(.*\)/, '') + ' injection ' + eye + next);
      }
    });
    if (!reasons.length) reasons.push('retina follow-up' + (record.visit.dilation ? ', dilated exam' : ''));
    const line = 'Book in ' + iv.label + ' — week of ' + S.fmtDate(mondayOf(target)) + ' (target ' + S.fmtDate(target) + '). ' + cap(reasons.join('; ')) + '.';
    return { interval: iv, target, weekOf: mondayOf(target), reasons, source, line };
  };

  /* ── The note ───────────────────────────────────────────────────────────── */
  const pad = (s, n) => { s = String(s == null ? '' : s); return s.length >= n ? s + ' ' : s + ' '.repeat(n - s.length); };
  const yn = v => (v === 'yes' ? 'yes' : v === 'no' ? 'no' : '');

  function rxText(rx) {
    if (!rx || (!rx.sph && !rx.cyl)) return '';
    let s = rx.sph || 'plano';
    if (rx.cyl) s += ' ' + rx.cyl + (rx.axis ? ' × ' + rx.axis : '');
    if (rx.add) s += ' add ' + rx.add;
    if (rx.va) s += ' (' + rx.va + ')';
    return s;
  }
  S.rxText = rxText;

  function findingsFor(record, eye, chart) { return record.findings.filter(f => f.eye === eye && f.chart === chart); }

  function segmentLines(record, eye, chart) {
    const e = record.eyes[eye];
    const lines = [];
    const kv = [];
    if (chart === 'anterior') {
      [['Lids', e.sle.lids], ['Conj', e.sle.conj], ['Cornea', e.sle.cornea], ['AC', e.sle.ac], ['Cells', e.sle.cells], ['Flare', e.sle.flare], ['Iris', e.sle.iris], ['Lens', e.sle.lens], ['NS', e.sle.ns], ['Cortical', e.sle.cortical], ['PSC', e.sle.psc], ['Angle', e.angle.vanHerick]].forEach(p => { if (p[1]) kv.push(p[0] + ' ' + p[1]); });
    } else {
      [['Vitreous', e.fundus.vitreous], ['Disc', e.fundus.disc], ['C/D', e.fundus.cdr], ['Macula', e.fundus.macula], ['Vessels', e.fundus.vessels], ['Periphery', e.fundus.periphery], ['PVR', e.fundus.pvr]].forEach(p => { if (p[1]) kv.push(p[0] + ' ' + p[1]); });
    }
    if (kv.length) lines.push(eye + ': ' + kv.join('; ') + '.');
    const fs = findingsFor(record, eye, chart);
    if (fs.length && !kv.length) lines.push(eye + ':');
    fs.forEach((f, i) => lines.push('   ' + (i + 1) + '. ' + S.describe(f)));
    return lines;
  }

  S.note = function (record, opts) {
    opts = opts || {};
    const today = opts.today || new Date();
    const L = [];
    const p = record.patient, h = record.history, od = record.eyes.OD, os = record.eyes.OS;
    L.push('OPHTHALMIC EXAMINATION — ' + (record.visit.date || S.fmtDate(today)));
    if (p.name || p.mrn) L.push('Patient: ' + [p.name, p.mrn && 'MRN ' + p.mrn, p.dob && 'DOB ' + p.dob].filter(Boolean).join(' · '));
    if (record.visit.examiner) L.push('Examiner: ' + record.visit.examiner);
    if (p.referredBy) L.push('Referred by: ' + p.referredBy);

    const hist = [];
    if (h.cc) hist.push('Reason for visit: ' + h.cc);
    if (h.hpi) hist.push('History: ' + h.hpi);
    if (h.ocular) hist.push('Ocular history: ' + h.ocular);
    const sys = [];
    Object.keys(h.systemic).forEach(k => {
      const fd = CH.fields['history.systemic.' + k];
      const v = h.systemic[k];
      if (!v || !fd) return;
      sys.push(fd.type === 'yesno' ? fd.label.toLowerCase() + ' ' + yn(v) : fd.label.toLowerCase() + ': ' + v);
    });
    if (sys.length) hist.push('Systemic: ' + sys.join('; '));
    const fam = [];
    Object.keys(h.familyHx).forEach(k => { const v = h.familyHx[k]; if (v) fam.push(CH.fields['history.familyHx.' + k].label.replace('Family: ', '') + ' ' + yn(v)); });
    if (h.family) fam.push(h.family);
    if (fam.length) hist.push('Family history: ' + fam.join('; '));
    if (h.meds) hist.push('Medications: ' + h.meds);
    if (h.allergies) hist.push('Allergies: ' + h.allergies);
    if (hist.length) { L.push('', 'HISTORY'); hist.forEach(x => L.push(x)); }

    const rows = [
      ['VA sc', od.va.sc, os.va.sc], ['VA cc', od.va.cc, os.va.cc], ['Pinhole', od.va.ph, os.va.ph], ['Near', od.va.near, os.va.near],
      ['IOP (mmHg)', od.iop.value, os.iop.value],
      ['Pupils', [od.pupil.size && od.pupil.size + ' mm', od.pupil.reaction].filter(Boolean).join(', '), [os.pupil.size && os.pupil.size + ' mm', os.pupil.reaction].filter(Boolean).join(', ')],
      ['RAPD', od.pupil.rapd, os.pupil.rapd], ['Motility', od.motility, os.motility], ['Confrontation', od.cvf, os.cvf],
      ['Autorefraction', rxText(od.rx.auto), rxText(os.rx.auto)], ['Manifest', rxText(od.rx.manifest), rxText(os.rx.manifest)], ['Present Rx', rxText(od.rx.present), rxText(os.rx.present)],
    ].filter(r => r[1] || r[2]);
    if (rows.length) {
      L.push('', 'EXAMINATION');
      L.push(pad('', 16) + pad('OD', 22) + 'OS');
      rows.forEach(r => L.push(pad(r[0], 16) + pad(r[1] || '—', 22) + (r[2] || '—')));
      const m = od.iop.method || os.iop.method, t = od.iop.time || os.iop.time;
      if (m || t) L.push('Tonometry: ' + [m, t && 'at ' + t].filter(Boolean).join(' '));
    }

    const ant = segmentLines(record, 'OD', 'anterior').concat(segmentLines(record, 'OS', 'anterior'));
    if (ant.length) { L.push('', 'ANTERIOR SEGMENT'); ant.forEach(x => L.push(x)); }

    const post = segmentLines(record, 'OD', 'fundus').concat(segmentLines(record, 'OS', 'fundus'));
    if (post.length || record.visit.dilation || record.visit.method) {
      L.push('', 'POSTERIOR SEGMENT');
      if (record.visit.dilation) L.push('Dilated: ' + record.visit.dilation);
      if (record.visit.method) L.push('Examined with: ' + record.visit.method);
      post.forEach(x => L.push(x));
    }

    const oct = [];
    ['OD', 'OS'].forEach(eye => { const o = record.eyes[eye].oct; if (o.findings || o.cst) oct.push(eye + ': ' + [o.findings, o.cst && 'CST ' + o.cst + ' µm'].filter(Boolean).join('; ')); });
    if (oct.length) { L.push('', 'OCT'); oct.forEach(x => L.push(x)); }

    const inj = [];
    ['OD', 'OS'].forEach(eye => {
      const i = record.eyes[eye].inj;
      if (i.drug || i.number || i.interval || i.site || i.note) inj.push(eye + ': ' + [i.drug, i.number && 'injection #' + i.number, i.site && 'site ' + i.site, i.note, i.interval && 'interval ' + i.interval].filter(Boolean).join('; '));
    });
    if (inj.length) { L.push('', 'INTRAVITREAL INJECTION'); inj.forEach(x => L.push(x)); }

    if (record.assessment) L.push('', 'ASSESSMENT', record.assessment);
    if (record.plan) L.push('', 'PLAN', record.plan);
    if (record.followUp) {
      const b = S.booking(record, today);
      L.push('', 'FOLLOW-UP: ' + record.followUp + (b ? ' (week of ' + S.fmtDate(b.weekOf) + ')' : ''));
    }
    return L.join('\n');
  };

  /* ── Letter to the referring doctor ─────────────────────────────────────── */
  function sentenceList(items) {
    if (!items.length) return '';
    if (items.length === 1) return items[0];
    return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
  }
  function lower1(s) { return s ? s.charAt(0).toLowerCase() + s.slice(1) : s; }
  const NO_ARTICLE = /^(lattice|snail|white without|cobblestone|pigment|drusen|hard exudates|microaneurysms|asteroid|vitreous (haemorrhage|opacities)|silicone|gas|subretinal fluid|retinoschisis|panretinal|laser scars|cryotherapy|chorioretinal|geographic|macular oedema|corneal oedema|descemet|corneal neovasc|punctate|guttae|keratic|sutures|band keratopathy|conjunctival injection|posterior synechiae|iris neovasc|transillumination|posterior capsular|cataract|new vessels)/i;
  /** "a horseshoe tear …", "an operculated hole …", "lattice degeneration …" */
  function withArticle(desc) {
    if (NO_ARTICLE.test(desc)) return desc;
    return (/^[aeiou]/i.test(desc) ? 'an ' : 'a ') + desc;
  }

  S.letter = function (record, opts) {
    opts = opts || {};
    const today = opts.today || new Date();
    const p = record.patient, h = record.history, od = record.eyes.OD, os = record.eyes.OS;
    const who = p.name || 'this patient';
    const P = [];
    P.push(S.fmtDate(today));
    P.push('Dear ' + (p.referredBy || 'Colleague') + ',');
    P.push('Re: ' + [p.name || 'Patient', p.dob && 'DOB ' + p.dob, p.mrn && 'MRN ' + p.mrn].filter(Boolean).join(', '));

    let intro = 'Thank you for referring ' + who + ', whom I saw today' + (h.cc ? ' regarding ' + lower1(h.cc) : '') + '.';
    const sys = [];
    if (h.systemic.dm === 'yes') sys.push('diabetes');
    if (h.systemic.htn === 'yes') sys.push('hypertension');
    if (h.systemic.anticoag === 'yes') sys.push('anticoagulation');
    const neg = h.systemic.dm === 'no' && h.systemic.htn === 'no';
    if (sys.length) intro += ' Relevant medical history includes ' + sentenceList(sys) + '.';
    else if (neg) intro += ' There is no history of diabetes or hypertension.';
    if (h.ocular) intro += ' Ocular history: ' + h.ocular + '.';
    P.push(intro);

    const ex = [];
    const va = eye => { const e = record.eyes[eye]; return e.va.cc || e.va.sc ? (e.va.cc || e.va.sc) + (e.va.ph ? ' (pinhole ' + e.va.ph + ')' : '') : ''; };
    if (va('OD') || va('OS')) ex.push('Visual acuity was ' + [va('OD') && va('OD') + ' in the right eye', va('OS') && va('OS') + ' in the left'].filter(Boolean).join(' and ') + '.');
    if (od.iop.value || os.iop.value) ex.push('Intraocular pressure was ' + [od.iop.value && od.iop.value + ' mmHg right', os.iop.value && os.iop.value + ' mmHg left'].filter(Boolean).join(' and ') + '.');
    ['OD', 'OS'].forEach(eye => {
      const a = findingsFor(record, eye, 'anterior');
      const e = record.eyes[eye];
      const bits = [];
      if (e.sle.ns) bits.push(e.sle.ns + ' nuclear sclerosis');
      a.forEach(f => bits.push(withArticle(lower1(S.describe(f)))));
      if (bits.length) ex.push('Anterior segment of the ' + S.eyeName(eye) + ': ' + bits.join('; ') + '.');
    });
    ['OD', 'OS'].forEach(eye => {
      const fs = findingsFor(record, eye, 'fundus');
      const e = record.eyes[eye];
      if (fs.length) {
        ex.push('Dilated examination of the ' + S.eyeName(eye) + ' showed ' + sentenceList(fs.map(f => withArticle(lower1(S.describe(f))))) + '.' + (e.fundus.cdr ? ' Cup-to-disc ratio ' + e.fundus.cdr + '.' : ''));
      } else {
        const normal = [e.fundus.vitreous && 'vitreous ' + e.fundus.vitreous, e.fundus.disc && 'disc ' + e.fundus.disc, e.fundus.macula && 'macula ' + e.fundus.macula, e.fundus.periphery && 'periphery ' + e.fundus.periphery, e.fundus.pvr && 'PVR ' + e.fundus.pvr].filter(Boolean);
        if (normal.length) ex.push('The ' + S.eyeName(eye) + ' fundus: ' + normal.join(', ') + '.');
      }
      if (e.oct.findings || e.oct.cst) ex.push('OCT of the ' + S.eyeName(eye) + ': ' + [e.oct.findings, e.oct.cst && 'central subfield thickness ' + e.oct.cst + ' µm'].filter(Boolean).join(', ') + '.');
      if (e.inj.drug) ex.push('The ' + S.eyeName(eye) + ' received an intravitreal injection of ' + e.inj.drug + (e.inj.number ? ' (injection ' + e.inj.number + ')' : '') + (e.inj.interval ? '; the treatment interval is now ' + e.inj.interval : '') + '.');
    });
    if (ex.length) P.push(ex.join(' '));

    if (record.assessment) P.push('Impression: ' + record.assessment.replace(/\n+/g, '; ') + '.');
    if (record.plan) P.push('Plan: ' + record.plan.replace(/\n+/g, '; ') + '.');
    if (record.followUp) P.push('I will see ' + (p.name ? p.name.split(' ')[0] : 'the patient') + ' again in ' + record.followUp + '.');
    P.push('Thank you for involving me in this patient\'s care.');
    P.push('Sincerely,\n' + (record.visit.examiner || ''));
    return P.join('\n\n').replace(/\.\./g, '.');
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = CH;
})(typeof window !== 'undefined' ? window : globalThis);
