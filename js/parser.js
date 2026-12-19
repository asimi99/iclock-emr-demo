/* iClock — the grammar.
 *
 * Speech-recognition text in, chart actions out. Deterministic and pure:
 *   CH.parser.normalize(text) -> string
 *   CH.parser.parse(text, ctx) -> { actions, ctx, normalized }
 *
 * Four stages, in file order:
 *   1. tables     phrase lexicon built once from the catalogue
 *   2. normalise  spelling, units, number words -> digits
 *   3. tagging    token stream -> typed spans (longest phrase first)
 *   4. assembly   spans -> actions, left to right
 */
(function (root) {
  'use strict';
  const CH = (root.CH = root.CH || {});
  if (!CH.lesions && typeof require === 'function') { try { require('./catalog.js'); } catch (e) { /* browser loads it by <script> */ } }
  const P = (CH.parser = {});
  const L = CH.lesions || {};
  const F = CH.fields || {};
  const geo = CH.geo;

  /* ══ 1. TABLES ═════════════════════════════════════════════════════════ */

  const set = s => new Set(s.split(' '));
  const UINT = /^\d+$/;
  const UNUM = /^\d+(\.\d+)?$/;
  const NUM = /^[+-]?\d+(\.\d+)?$/;
  const FRACTION = /^\d+\/\d+(\.\d+)?$/;
  const GRADE_TOK = /^(0\.5|[0-4])\+$/;
  const TIME_TOK = /^\d{1,2}:\d{2}$/;
  const isBreak = w => w === '.' || w === ',';

  const ONES = { zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 };
  const TENS = { twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
  const SPELL = { disk: 'disc', disks: 'discs', millimeter: 'mm', millimeters: 'mm', millimetre: 'mm', millimetres: 'mm', mils: 'mm', mil: 'mm', mms: 'mm', dds: 'dd', percentage: 'percent', thru: 'through', til: 'until', till: 'until' };
  const UNIT = { mm: 'mm', dd: 'DD', ch: 'ch' };
  const DURATION = { day: 'day', days: 'day', week: 'week', weeks: 'week', month: 'month', months: 'month', year: 'year', years: 'year' };
  // words after a number that mean it is a measurement or a count, never a clock hour
  const MEASURE = set('mm dd ch percent mg degrees degree spots microns micron gauge plus hg days day weeks week months month years year');
  const SNELLEN = { 20: set('10 12 12.5 15 16 20 25 30 32 40 50 60 63 64 70 80 100 125 150 160 200 250 300 320 400 500 600 640 800'), 6: set('3 4 4.5 5 6 7.5 9 12 15 18 24 30 36 48 60 90 120') };
  const HALF_DIR = set('superior inferior nasal temporal upper lower');
  // words after which "<hour> <minutes>" is a clock position or a time ("at eleven thirty", "to twelve thirty")
  const CLOCK_LEAD = set('at to through until from between around about approximately');

  const FILLER = set('and the there is a an with some are of um uh okay ok so then also patient has shows noted seen i see we have eye eyes in was were it that this');
  // words inside a finding frame that carry no meaning of their own, so they stay out of finding.note
  const NOTE_STOP = new Set([...FILLER, ...set('at on near to from by measuring measures about approximately roughly size sized located extending extends x or around just which')]);
  const GROUP_SKIP = set('and or is are was of in the at a an to by with using measured today eye eyes on');
  const UPDATE_SKIP = set('the is has have been now looks appears remains still in are was well');
  const NEG_SKIP = set('any obvious definite visible apparent new other associated significant the a of evidence signs sign known drug');
  const QUESTION = set('any do does did have you');
  const DISEASE_TAIL = set('retinopathy maculopathy macular papillopathy changes eye ophthalmopathy orbitopathy');
  const GAZE = set('look looking looks gaze turn up down straight');
  const NOT_EYE_NEXT = set('now away hand handed over behind there here back side');
  const NOT_EYE_PREV = set('all thats quite exactly just about');
  const DEFAULT_BOTH = set('pupil.size pupil.reaction pupil.rapd motility cvf');
  const VALUE_TYPES = set('va near iop cdr number mm interval grade drug');
  // dictation headings: the only keys that always end a verbatim capture mid-sentence
  const HEADINGS = set('assessment plan followUp');

  // Words that switch the "numbers here are acuities / dioptres" reading on and off during normalisation.
  const VA_WORDS = new Set(), RX_WORDS = new Set(), CTX_RESET = new Set(), YESNO_WORDS = new Set();
  Object.keys(F).forEach(path => {
    const fd = F[path];
    (fd.say || []).forEach(p => {
      const ws = p.split(' ');
      if (fd.type === 'va' || fd.type === 'near') ws.forEach(w => VA_WORDS.add(w));
      else if (fd.type === 'rx') ws.forEach(w => RX_WORDS.add(w));
      else if (!FILLER.has(ws[0])) CTX_RESET.add(ws[0]);
      if (fd.type === 'yesno' && ws.length === 1) YESNO_WORDS.add(p);
    });
  });
  ['with', 'to', 'visual', 'without', 'best'].forEach(w => { VA_WORDS.delete(w); RX_WORDS.delete(w); });
  ['add', 'sphere', 'cylinder'].forEach(w => RX_WORDS.add(w));
  VA_WORDS.forEach(w => CTX_RESET.delete(w));
  RX_WORDS.forEach(w => CTX_RESET.delete(w));

  /* The lexicon: every phrase the grammar knows, keyed by its first word,
   * longest first. One phrase can play several roles ("trace" is a grade and
   * a severity; "peripheral" is a zone on both charts); assembly picks by context. */
  const PHRASES = new Map();
  const LEX = new Map();
  function addPhrase(phrase, role, value) {
    const words = prep(phrase).filter(w => !isBreak(w));
    if (!words.length) return;
    const key = words.join(' ');
    let e = PHRASES.get(key);
    if (!e) { e = { key, words, n: words.length }; PHRASES.set(key, e); }
    if (role === 'lesionCtx') { e.lesionCtx = e.lesionCtx || []; if (e.lesionCtx.indexOf(value) < 0) e.lesionCtx.push(value); }
    else if (e[role] === undefined) e[role] = value;
    return e;
  }
  const each = (obj, fn) => Object.keys(obj || {}).forEach(k => fn(k, obj[k]));
  const plural = p => (/(s|x|ch|y)$/.test(p) || (p.indexOf(' ') < 0 && p.length <= 3) ? null : p + 's');

  function buildTables() {
    each(CH.eyeWords, (eye, list) => list.forEach(p => {
      addPhrase(p, 'eye', eye);
      ['the', 'in the', 'of the', 'on the', 'for the', 'in'].forEach(pre => { if (p.indexOf('the ') !== 0) addPhrase(pre + ' ' + p, 'eye', eye); });
    }));
    each(CH.sectionWords, (sec, list) => list.forEach(p => addPhrase(p, 'section', sec)));
    each(CH.commands, (name, def) => def.say.forEach(p => addPhrase(p, 'command', name)));
    each(CH.statuses, (st, def) => def.say.forEach(p => addPhrase(p, 'status', st)));
    each(CH.quadrants, (q, def) => def.say.forEach(p => addPhrase(p, 'quadrant', q)));
    each(CH.zones.fundus, (z, def) => def.say.forEach(p => addPhrase(p, 'zoneF', z)));
    each(CH.zones.anterior, (z, def) => def.say.forEach(p => addPhrase(p, 'zoneA', z)));
    each(L, (id, def) => {
      (def.say || []).forEach(p => { addPhrase(p, 'lesion', id); const pl = plural(p); if (pl) { const e = addPhrase(pl, 'lesion', id); if (e.lesion === id) e.plural = true; } });
      (def.sayCtx || []).forEach(p => { addPhrase(p, 'lesionCtx', id); const pl = plural(p); if (pl) addPhrase(pl, 'lesionCtx', id).plural = true; });
    });
    PHRASES.forEach(e => { if ((e.lesion || e.lesionCtx) && /[^su]s$/.test(e.key) && !/(is|ss)$/.test(e.key)) e.plural = true; });
    each(F, (path, fd) => {
      (fd.say || []).forEach(p => addPhrase(p, 'field', path));
      if (fd.type === 'drug') each(fd.values, (name, forms) => forms.forEach(p => addPhrase(p, 'drug', name)));
      if (path === 'iop.method') each(fd.values, (name, forms) => forms.forEach(p => addPhrase(p, 'method', name)));
    });

    // The grammar's own vocabulary (not in the catalogue).
    const own = (role, value, phrases) => phrases.forEach(p => addPhrase(p, role, value));
    own('neg', true, ['no', 'without', 'no evidence of', 'no sign of', 'no signs of', 'negative for', 'free of', 'absence of', 'denies', 'not', 'non', 'nor']);
    own('yesmark', true, ['history of', 'has a history of', 'past history of', 'prior history of', 'known history of']);
    own('full', true, ['360', '360 degrees', 'circumferential', 'circumferentially', 'all quadrants', 'all four quadrants', 'in all quadrants', 'in all four quadrants', 'for 360 degrees']);
    // soft extents describe the lesion's form as much as its reach: a quadrant or a clock said with them wins ("bleb superiorly diffuse")
    own('full', 'soft', ['diffuse', 'diffusely', 'total', 'encircling']);
    // a self-correction: what follows replaces what was just said ("at 3 sorry 4 o'clock")
    own('correct', true, ['sorry', 'correction', 'i mean']);
    ['superior', 'inferior', 'nasal', 'temporal'].forEach(q => addPhrase(q + ' half', 'half', q));
    own('half', 'superior', ['upper half']); own('half', 'inferior', ['lower half']);
    own('vaval', 'CF', ['count fingers', 'counting fingers', 'finger counting', 'cf']);
    own('vaval', 'HM', ['hand motion', 'hand motions', 'hand movement', 'hand movements', 'hm']);
    own('vaval', 'LP', ['light perception', 'perception of light', 'lp']);
    own('vaval', 'NLP', ['no light perception', 'no perception of light', 'nlp']);
    own('maculaOn', true, ['macula on', 'mac on', 'macula attached', 'macula spared', 'macula sparing', 'sparing the macula', 'macula is on']);
    own('maculaOn', false, ['macula off', 'mac off', 'macula involving', 'involving the macula', 'macula involved', 'macula detached', 'macula is off']);
    own('srf', true, ['with subretinal fluid', 'with a cuff of fluid', 'with cuff of fluid', 'with srf', 'with a cuff of subretinal fluid', 'with cuff of subretinal fluid', 'with surrounding subretinal fluid', 'with surrounding fluid']);
    own('traction', true, ['with traction', 'under traction', 'with vitreous traction', 'with persistent traction']);
    ['pigmented', 'elevated', 'flat', 'bullous', 'shallow'].forEach(w => addPhrase(w, 'bool', w));
    ['chronic', 'old', 'fresh', 'new', 'acute'].forEach(w => addPhrase(w, 'age', w));
    ['single', 'few', 'several', 'multiple', 'scattered', 'numerous'].forEach(w => addPhrase(w, 'count', w));
    own('count', 'few', ['a few']);
    ['mild', 'moderate', 'severe', 'dense', 'trace'].forEach(w => addPhrase(w, 'severity', w));
    ['epithelial', 'subepithelial', 'anterior stromal', 'mid stromal', 'deep stromal', 'stromal', 'endothelial', 'full thickness'].forEach(w => addPhrase(w, 'depth', w));
    // Catalogue gaps covered locally (see catalog_requests): "c/d" as a cup-disc key, and
    // "injection" as conjunctival injection, which is only safe inside the anterior section.
    own('field', 'fundus.cdr', ['c d']);
    addPhrase('injection', 'lesionCtx', 'injection').strict = true;

    PHRASES.forEach(e => { const k = e.words[0]; if (!LEX.has(k)) LEX.set(k, []); LEX.get(k).push(e); });
    LEX.forEach(list => list.sort((a, b) => b.n - a.n));
  }

  /* ══ 2. NORMALISE ══════════════════════════════════════════════════════ */

  /** Characters: lower-case, drop apostrophes, keep . / : - + only where a number needs them; sentence marks become break tokens. */
  function clean(text) {
    let s = String(text == null ? '' : text).toLowerCase();
    s = s.replace(/[‘’ʼ'`]/g, '').replace(/[−–—]/g, '-')
      .replace(/%/g, ' percent ').replace(/#/g, ' number ').replace(/×/g, ' x ')
      .replace(/[!?\n\r]/g, ' . ').replace(/[;,]/g, ' , ')
      .replace(/[^a-z0-9.,\/:+\-\s]/g, ' ')
      .replace(/(\d)\s+\+(?![\d.])/g, '$1+')
      .replace(/[:\/+\-]/g, (ch, k, str) => {
        const a = str[k - 1] || ' ', b = str[k + 1] || ' ';
        const da = a >= '0' && a <= '9', db = b >= '0' && b <= '9';
        if (ch === ':' || ch === '/') return da && db ? ch : ' ';
        if (ch === '+') return da ? '+ ' : db || b === '.' ? ' +' : ' ';
        if (da && db) return ' to ';
        return db || b === '.' ? ' -' : ' ';
      })
      .replace(/(^|[\s+\-])\.(?=\d)/g, '$10.')
      .replace(/\.(?!\d)/g, ' . ').replace(/([a-z])\.(?=\d)/g, '$1 . ')
      .replace(/(\d)(mm|dd|ch)\b/g, '$1 $2').replace(/(\d)x(?=\d)/g, '$1 x ').replace(/\b([xq])(?=\d)/g, '$1 ');
    return s.split(/\s+/).filter(Boolean);
  }

  function spell(w) {
    if (SPELL[w]) return SPELL[w];
    if (w.indexOf('haem') >= 0) w = w.replace(/haem/g, 'hem');
    if (w.indexOf('oedema') >= 0) w = w.replace(/oedema/g, 'edema');
    return w;
  }

  /** A spoken number below 100 at t[i]: { v, n words used } or null. "twenty two hundred" keeps twenty apart (20/200). */
  function smallAt(t, i) {
    const w = t[i];
    if (w in TENS) {
      const u = ONES[t[i + 1]];
      return u >= 1 && u <= 9 && t[i + 2] !== 'hundred' ? { v: TENS[w] + u, n: 2 } : { v: TENS[w], n: 1 };
    }
    return w in ONES ? { v: ONES[w], n: 1 } : null;
  }
  const digitOf = w => (w in ONES && ONES[w] < 10 ? String(ONES[w]) : /^\d$/.test(w || '') ? w : null);

  /** Number words -> digit tokens, with only the context-free compounds ("twenty five", "three hundred ten", "point seven five"). */
  function numberWords(t) {
    const out = [];
    for (let i = 0; i < t.length;) {
      const w = t[i];
      if (w === 'point') {
        let j = i + 1, dec = '';
        for (let d; (d = digitOf(t[j])) != null; j++) dec += d;
        if (!dec) { const s = smallAt(t, j); if (s && s.v >= 10) { dec = String(s.v); j += s.n; } }
        if (dec) {
          const prev = out[out.length - 1];
          const int = prev !== undefined && /^[+-]?\d+$/.test(prev) ? out.pop() : '0';
          out.push(int + '.' + dec); i = j; continue;
        }
      }
      const s = smallAt(t, i) || (/^[1-9]$/.test(w) && t[i + 1] === 'hundred' ? { v: +w, n: 1 } : null);
      if (s) {
        let v = s.v, n = s.n;
        if (t[i + n] === 'hundred' && v < 10) {
          v *= 100; n++;
          if (t[i + n] === 'and' && smallAt(t, i + n + 1)) n++;
          const r = smallAt(t, i + n);
          if (r) { v += r.v; n += r.n; }
        }
        out.push(String(v)); i += n; continue;
      }
      out.push(w); i++;
    }
    return out;
  }

  const unitAhead = (a, i) => a[i] in UNIT || a[i] === 'oclock' || (a[i] === 'o' && a[i + 1] === 'clock') ||
    (a[i] === 'disc' && /^diameters?$/.test(a[i + 1] || '')) || (a[i] === 'clock' && /^hours?$/.test(a[i + 1] || ''));
  const clockInt = w => UINT.test(w || '') && +w >= 1 && +w <= 12;

  /** Context-dependent merges: units, halves, 20/40, dioptres, grades, clock minutes. */
  function contextNumbers(a) {
    const out = [];
    let vision = false, rx = false;
    for (let i = 0; i < a.length;) {
      const w = a[i], n1 = a[i + 1], n2 = a[i + 2], prev = out[out.length - 1];
      const put = (tok, used) => { out.push(tok); i += used; };
      if (VA_WORDS.has(w)) vision = true;
      else if (RX_WORDS.has(w)) vision = rx = true;
      else if (CTX_RESET.has(w)) vision = rx = false;

      if (w === 'o' && n1 === 'clock') { put('oclock', 2); continue; }
      // "tear film" and "artificial tears" are not retinal tears
      if (w === 'tear' && n1 === 'film') { put('tearfilm', 2); continue; }
      if (w === 'artificial' && /^tears?$/.test(n1 || '')) { put('artificialtears', 2); continue; }
      if (w === 'a' && n1 === 'clock' && UNUM.test(prev || '')) { put('oclock', 2); continue; }
      if (w === 'oclock' && /^positions?$/.test(n1 || '')) { put('oclock', 2); continue; }
      if (w === 'clock' && /^hours?$/.test(n1 || '')) { put('ch', 2); continue; }
      if (w === 'disc' && /^diameters?$/.test(n1 || '')) { put('dd', 2); continue; }
      if (w === 'per' && n1 === 'cent') { put('percent', 2); continue; }

      if (w === 'half' && n1 === 'past' && clockInt(n2)) { put(n2 + ':30', 3); continue; }
      if (w === 'and' && (n1 === 'a' || n1 === 'an') && (n2 === 'half' || n2 === 'quarter') && UNUM.test(prev || '')) {
        out[out.length - 1] = String(+prev + (n2 === 'half' ? 0.5 : 0.25)); i += 3; continue;
      }
      if (w === 'half' && !HALF_DIR.has(prev)) { put('0.5', n1 === 'a' || n1 === 'an' ? 2 : 1); continue; }
      if ((w === 'a' || w === 'an') && n1 === 'half') { put('0.5', 2); continue; }
      if (w === 'quarter' || (w === 'a' && n1 === 'quarter')) { put('0.25', w === 'a' ? 2 : 1); continue; }

      if (w === 'over' && UNUM.test(prev || '') && UNUM.test(n1 || '')) { out[out.length - 1] = prev + '/' + n1; i += 2; continue; }
      if ((w === 'for' || w === 'won') && unitAhead(a, i + 1)) { put(w === 'for' ? '4' : '1', 1); continue; }
      if (w === '3' && n1 === '60') { put('360', 2); continue; }

      if (w === 'minus' || w === 'plus') {
        // a partial Snellen line ("20/50 minus two") stays a whole letter count, not dioptres
        if (FRACTION.test(prev || '') && /^[1-4]$/.test(n1 || '')) { put((w === 'minus' ? '-' : '+') + n1, 2); continue; }
        const gradePrev = w === 'plus' && /^(0\.5|[1-4])$/.test(prev || '');
        if (UNUM.test(n1 || '') && !(gradePrev && !rx)) {
          let val, used = 2;
          if (UINT.test(n1) && +n1 <= 20 && /^(00|25|50|75)$/.test(n2 || '')) { val = +n1 + +n2 / 100; used = 3; }
          else if (n1.indexOf('.') >= 0) val = +n1;
          else val = +n1 >= 25 ? +n1 / 100 : +n1;
          put((w === 'minus' ? '-' : '+') + val.toFixed(2), used); continue;
        }
        if (gradePrev) { out[out.length - 1] = prev + '+'; i++; continue; }
      }
      if ((w === 'axis' || w === 'x' || w === 'times') && n1 === '1' && /^\d\d$/.test(n2 || '') && +n2 <= 80) { out.push(w); put('1' + n2, 3); continue; }
      if (vision && SNELLEN[w] && SNELLEN[w].has(n1)) { put(w + '/' + n1, 2); continue; }
      if (clockInt(w) && /^(15|30|45)$/.test(n1 || '') &&
        (n2 === 'oclock' || (n2 === 'o' && a[i + 3] === 'clock') || (CLOCK_LEAD.has(prev) && !MEASURE.has(n2) && !unitAhead(a, i + 2)))) { put(w + ':' + n1, 2); continue; }
      put(w, 1);
    }
    return out;
  }

  /** Text -> normalised tokens. Sentence marks survive as '.' and ',' break tokens for the assembler. */
  function prep(text) {
    let t = clean(text).map(spell);
    const split = [];
    t.forEach((w, i) => {
      // a recogniser stutter ("from 10 to to 12"); number words repeat for real ("twenty twenty")
      if (w === t[i - 1] && /^[a-z]+$/.test(w) && !(w in ONES) && !(w in TENS) && w !== 'hundred') return;
      if (w.length > 6 && w.indexOf('non') === 0 && YESNO_WORDS.has(w.slice(3))) split.push('non', w.slice(3));
      else split.push(w);
    });
    t = contextNumbers(numberWords(split));
    return t.filter((w, i) => !(isBreak(w) && (i === 0 || isBreak(t[i - 1]))));
  }

  P.normalize = function (text) {
    try { return prep(text).filter(w => !isBreak(w)).join(' '); } catch (e) { return ''; }
  };

  /* ══ 3. TAGGING ════════════════════════════════════════════════════════ */

  const BARE_EYE = set('right left');

  /** Guards that keep a phrase from being read in the wrong sense: "all right", "look to the left", "diabetic retinopathy". */
  function accepts(e, t, i) {
    if (e.eye && BARE_EYE.has(e.words[e.words.length - 1])) {
      const handMotion = t[i + e.n] === 'hand' && /^(motions?|movements?)$/.test(t[i + e.n + 1] || '');   // "right hand motions" is vision
      if ((NOT_EYE_NEXT.has(t[i + e.n]) && !handMotion) || NOT_EYE_PREV.has(t[i - 1])) return false;
      for (let j = Math.max(0, i - 4); j < i; j++) if (GAZE.has(t[j])) return false;
    }
    if (e.field && F[e.field].type === 'yesno' && !e.lesion && !e.lesionCtx && DISEASE_TAIL.has(t[i + e.n])) return false;
    return true;
  }

  function numSpan(w, i) {
    if (FRACTION.test(w)) return { k: 'frac', v: w, a: i, b: i + 1 };
    if (GRADE_TOK.test(w)) return { k: 'grade', v: w, a: i, b: i + 1 };
    if (TIME_TOK.test(w)) { const p = w.split(':'); return { k: 'time', v: w, h: +p[0], m: +p[1], a: i, b: i + 1 }; }
    if (NUM.test(w)) return { k: 'num', v: +w, raw: w, signed: /^[+-]/.test(w), int: /^[+-]?\d+$/.test(w), a: i, b: i + 1 };
    return null;
  }

  /** Tokens -> spans: 'brk' (sentence mark), 'p' (a known phrase, longest first), 'num' | 'frac' | 'grade' | 'time', or 'w' (any other word). */
  function tag(t) {
    const S = [];
    for (let i = 0; i < t.length;) {
      const w = t[i];
      if (isBreak(w)) { S.push({ k: 'brk', w, a: i, b: i + 1 }); i++; continue; }
      let hit = null;
      const list = LEX.get(w);
      if (list) {
        for (let x = 0; x < list.length && !hit; x++) {
          const e = list[x];
          if (i + e.n > t.length) continue;
          let ok = true;
          for (let j = 1; j < e.n && ok; j++) ok = t[i + j] === e.words[j];
          if (ok && accepts(e, t, i)) hit = e;
        }
      }
      if (hit) { S.push({ k: 'p', e: hit, a: i, b: i + hit.n }); i += hit.n; continue; }
      S.push(numSpan(w, i) || { k: 'w', w, a: i, b: i + 1 });
      i++;
    }
    return S;
  }

  /** Tokens back to readable text: marks re-attached, "70 percent" -> "70%", "oclock" -> "o'clock". */
  function surface(toks) {
    const out = [];
    toks.forEach(w => { if (isBreak(w)) { if (out.length) out[out.length - 1] += w; } else out.push(w); });
    return out.join(' ')
      .replace(/(\d) percent\b/g, '$1%')
      .replace(/\boclock\b/g, "o'clock")
      .replace(/\btearfilm\b/g, 'tear film')
      .replace(/\bartificialtears\b/g, 'artificial tears')
      .replace(/(\d) dd\b/g, '$1 DD')
      .replace(/(\d) ch\b/g, '$1 clock hours')
      .replace(/^[.,\s]+|[.,\s]+$/g, '');
  }

  /* ══ 4. ASSEMBLY ═══════════════════════════════════════════════════════ */

  const R = (s, r) => (s && s.k === 'p' ? s.e[r] : undefined);
  const W = s => (s && s.k === 'w' ? s.w : null);
  const isW = (s, words) => !!s && s.k === 'w' && words.has(s.w);
  const isLesionSpan = s => !!s && s.k === 'p' && !!(s.e.lesion || s.e.lesionCtx);
  const EYE_LIST = { OD: ['OD'], OS: ['OS'], OU: ['OD', 'OS'] };
  const PREP_EYE = set('in of on for');
  const SIZE_ADJ = set('small large big tiny little huge broad thin linear round oval irregular faint subtle prominent extensive localized localised focal');
  const LEAD = set('at on near located just about approximately approx roughly measuring measures measured size sized around of');
  const AT_ON = set('at on');
  const FROM_BETWEEN = set('from between');
  const RANGE_TO = set('to through until');
  const AND = set('and');
  const OCLOCK = set('oclock');
  const TO_OF_FROM = set('to of from');
  const BY_X = set('by x');
  const ONTO = set('onto');
  const ON_KEY = set('on per');
  const ARTICLE = set('a an another some');
  const PLACE = set('pos quadrant zone ref');
  // the words of an amendment said on its own ("actually make that 3 o'clock", "move it to 2")
  const AMEND_VERBS = set('actually make change move put instead rather');
  const THE = set('the');
  const LANDMARK_SKIP = set('the optic');
  const DIR_WORDS = { anterior: 'anterior', posterior: 'posterior', inside: 'inside', outside: 'outside', behind: 'posterior', within: 'inside' };
  const RX_LABEL = set('sphere sph cylinder cyl with');
  const RX_AXIS = set('axis x times at');
  const DOSE = set('mg mcg milligrams milligram dose of');
  const DRUG_LEAD = set('to in into for');
  const YES_AFTER = set('yes positive present');
  const NO_AFTER = set('negative none absent nil');
  const LIST_JOIN = set('or nor and');
  const NEG_EXTRA = set('on taking had have has been history');
  const EVERY = set('every q');
  const ZERO_WORDS = set('none zero nil');
  const VH_WORDS = set('open narrow closed occludable');
  const DIST_UNIT = { feet: 'ft', foot: 'ft', ft: 'ft', meters: 'm', meter: 'm', metres: 'm', metre: 'm', m: 'm', inches: 'in', inch: 'in' };
  const ROMAN = { i: '1', ii: '2', iii: '3', iv: '4' };
  const TRIM = set('and the is are was were with of a an to');
  const QSTART = set('how what when where why who any');
  const QAUX = set('do does did can could would will have has are were should is');
  const QSUBJ = set('you your it they he she we there');
  const VAL_SKIP = new Set([...GROUP_SKIP, ...set('mm hg mmhg microns micron um ou')]);
  // second person: a sentence with one of these (outside a catalogue phrase or a verbatim capture) is said to the patient
  const YOU = set('you your youre yours yourself');
  const THANK = set('thank');
  // a personal subject before a status verb narrates what was done ("we lasered that tear"); it updates nothing
  const NARRATOR = set('we i you they he she');
  const NARRATOR_SKIP = set('already just previously have had also');
  // a lesion named with one of these refers to one already charted ("the tear has healed")
  const DEFINITE = set('the that this these those');
  // per-field tidying of dictated text: "pvr grade c cp 3" -> "grade C, CP 3"
  const FORMAT = {
    'fundus.pvr': v => v.replace(/\b(grade )?([abcd])\b/g, (m, g, l) => (g || '') + l.toUpperCase()).replace(/\b(cp|ca)\s*(\d+)/g, (m, x, n) => x.toUpperCase() + ' ' + n),
  };
  const NEAR = set('around surrounding encircling over at on to near treating posterior anterior behind');
  // eye fields that name a sign: saying the sign asserts it ("right apd", "positive rapd left eye")
  const SIGN = set('pupil.rapd');
  // a lesion said "with" another that the Finding shape also carries as an attribute of it
  const ATTR_LESION = { srf: 'srf' };
  // words that never count as "not understood": filler, glue and the small talk around an exam
  const IGNORE = new Set([...FILLER, ...NOTE_STOP, ...set('youre you your yours im were its everything looks look looking good great fine alright all just now today lets let me take quick here there again please thank thanks yeah yes hmm ah oh well ok okay very nice perfect sure go going gonna er um uh then next')]);

  const fmtNum = v => String(Math.round(v * 100) / 100);
  const fmtDiopter = v => (v === 0 ? 'plano' : (v > 0 ? '+' : '-') + Math.abs(v).toFixed(2));
  const onArc = (from, to, h) => geo.span(from, h) <= geo.span(from, to);

  /** Normalised say/sayCtx phrases per lesion, for "the tear has healed" -> which lesions a tear can be. */
  let SAYN = null;
  function sayNorm() {
    if (SAYN) return SAYN;
    SAYN = {};
    Object.keys(L).forEach(id => { SAYN[id] = (L[id].say || []).concat(L[id].sayCtx || []).map(p => prep(p).filter(w => !isBreak(w)).join(' ')); });
    return SAYN;
  }

  /* ── Reading small structures at a span index ───────────────────────── */

  /** A clock hour at span j: { h, end }. "2" -> 2, "7:30" -> 7.5. */
  function clockAt(S, j) {
    const s = S[j];
    if (!s) return null;
    if (s.k === 'num' && s.int && !s.signed && s.v >= 1 && s.v <= 12) return { h: s.v, end: j + 1 };
    if (s.k === 'time' && s.h >= 1 && s.h <= 12 && s.m < 60) return { h: s.h + s.m / 60, end: j + 1 };
    return null;
  }
  const unitOf = s => (s && s.k === 'w' && UNIT[s.w]) || null;
  const measureAt = s => !!s && s.k === 'w' && MEASURE.has(s.w);

  /** Disc, fovea, limbus, ora or equator named at span j ("the disc", "the optic nerve", "the limbus"). */
  function landmarkAt(S, j) {
    while (isW(S[j], LANDMARK_SKIP)) j++;
    const s = S[j];
    if (!s) return null;
    const f = R(s, 'field'), zf = R(s, 'zoneF'), za = R(s, 'zoneA'), w = W(s);
    let lm = null;
    if (f === 'fundus.disc' || zf === 'disc') lm = 'disc';
    else if ((f === 'fundus.macula' && /fovea|macula/.test(s.e.key)) || zf === 'fovea' || zf === 'macula') lm = 'fovea';
    else if (za === 'limbus' || w === 'limbus') lm = 'limbus';
    else if (zf === 'ora' || w === 'ora') lm = 'ora';
    else if (zf === 'equator' || w === 'equator') lm = 'equator';
    return lm ? { lm, end: j + 1 } : null;
  }

  /** Clock position at j: a single hour, a clockwise range, or a list of hours. */
  function readPosition(S, j, inFrame, lead) {
    let from = null;
    if (isW(S[j], FROM_BETWEEN)) { from = S[j].w; j++; }
    const c1 = clockAt(S, j);
    if (!c1 || measureAt(S[c1.end]) || unitOf(S[c1.end])) return null;
    j = c1.end;
    if (isW(S[j], RANGE_TO) || (from === 'between' && isW(S[j], AND))) {
      const c2 = clockAt(S, j + 1);
      if (c2 && !measureAt(S[c2.end]) && !unitOf(S[c2.end])) {
        let end = c2.end;
        const oc = isW(S[end], OCLOCK);
        if (oc) end++;
        if (oc || from || inFrame) return { kind: 'pos', val: { type: 'range', from: c1.h, to: c2.h }, end };
      }
    }
    const hs = [c1.h];
    let k = j;
    for (;;) {
      let m = k;
      while (isW(S[m], AND) || (S[m] && S[m].k === 'brk' && S[m].w === ',')) m++;
      const c = clockAt(S, m);
      if (!c || measureAt(S[c.end]) || unitOf(S[c.end])) break;
      hs.push(c.h);
      k = c.end;
    }
    if (hs.length > 1) {
      const oc = isW(S[k], OCLOCK);
      if (oc || (inFrame && lead)) return { kind: 'pos', val: { type: 'list', hs }, end: oc ? k + 1 : k };
    }
    if (isW(S[j], OCLOCK)) return { kind: 'pos', val: { type: 'clock', h: c1.h }, end: j + 1 };
    if (inFrame && lead) return { kind: 'pos', val: { type: 'clock', h: c1.h }, end: j };
    return null;
  }

  /** After "<n> <unit>": a distance from a landmark ("2 mm from the limbus", "1 dd temporal to the disc"). */
  function readRefTail(S, j, dist, unit) {
    const z = R(S[j], 'zoneF');
    if (z === 'ant_equator' || z === 'post_equator') return { val: { landmark: 'equator', dist, unit, dir: z === 'ant_equator' ? 'anterior' : 'posterior' }, end: j + 1 };
    let m = j, dir = null, dirQ = null;
    const w = W(S[m]);
    if (w && DIR_WORDS[w]) { dir = DIR_WORDS[w]; m++; }
    else if (R(S[m], 'quadrant')) { dirQ = R(S[m], 'quadrant'); m++; }
    if (isW(S[m], TO_OF_FROM)) m++;
    else if (!dir && !dirQ) return null;
    const lm = landmarkAt(S, m);
    if (!lm) return null;
    const ref = { landmark: lm.lm, dist, unit, dir };
    if (dirQ) ref.dirQ = dirQ;
    if (lm.lm === 'limbus') ref.dir = dir === 'posterior' || dir === 'outside' ? 'outside' : 'inside';
    return { val: ref, end: lm.end };
  }

  /** A measurement at j: size ("2 by 3 mm", "half a disc diameter"), a percentage, or a distance from a landmark. */
  function readSize(S, j) {
    const s = S[j];
    let n1 = null;
    if (s && s.k === 'num' && !s.signed && s.v > 0) n1 = s.v;
    else if (isW(s, set('a an')) && unitOf(S[j + 1])) n1 = 1;
    if (n1 == null) return null;
    j++;
    if (isW(S[j], set('percent'))) return { kind: 'percent', val: n1, end: j + 1 };
    let n2 = null;
    if (isW(S[j], BY_X) && S[j + 1] && S[j + 1].k === 'num' && !S[j + 1].signed) { n2 = S[j + 1].v; j += 2; }
    const unit = unitOf(S[j]);
    if (!unit) return null;
    j++;
    const size = { w: n1, h: n2, unit };
    if (n2 == null && unit !== 'ch') {
      const ref = readRefTail(S, j, n1, unit);
      if (ref) return { kind: 'ref', val: ref.val, end: ref.end };
      if (isW(S[j], ONTO) || (W(S[j]) === 'on' && W(S[j + 1]) === 'to')) {
        let m = j + (W(S[j]) === 'onto' ? 1 : 2);
        while (isW(S[m], THE)) m++;
        if (R(S[m], 'field') === 'sle.cornea' || W(S[m]) === 'cornea') return { kind: 'size', val: size, end: m + 1 };
      }
    }
    return { kind: 'size', val: size, end: j };
  }

  const attr = (key, val, end) => ({ kind: 'attr', key, val, end });

  /** One modifier of a finding at span i, or null: where, how big, what kind. */
  function readMod(S, i, inFrame) {
    const s = S[i];
    if (!s || s.k === 'brk') return null;
    if (s.k === 'p') {
      const e = s.e;
      if (e.full) return { kind: 'pos', val: e.full === 'soft' ? { type: 'full', soft: true, word: e.key } : { type: 'full' }, end: i + 1 };
      if (e.half) return { kind: 'pos', val: { type: 'half', dir: e.half }, end: i + 1 };
      if (e.quadrant) {
        if (isW(S[i + 1], TO_OF_FROM)) {
          const lm = landmarkAt(S, i + 2);
          if (lm && (lm.lm === 'disc' || lm.lm === 'fovea')) return { kind: 'ref', val: { landmark: lm.lm, dist: 1, unit: 'DD', dir: null, dirQ: e.quadrant }, end: lm.end };
        }
        return { kind: 'quadrant', val: e.quadrant, end: i + 1 };
      }
      if (e.zoneF || e.zoneA) {
        if ((e.zoneF === 'ant_equator' || e.zoneF === 'post_equator') && isW(S[i + 1], set('by'))) {
          const sz = readSize(S, i + 2);
          if (sz && sz.kind === 'size' && sz.val.unit !== 'ch') return { kind: 'ref', val: { landmark: 'equator', dist: sz.val.w, unit: sz.val.unit, dir: e.zoneF === 'ant_equator' ? 'anterior' : 'posterior' }, end: sz.end };
        }
        return { kind: 'zone', val: { f: e.zoneF || null, a: e.zoneA || null }, end: i + 1 };
      }
      if (e.maculaOn !== undefined) return attr('maculaOn', e.maculaOn, i + 1);
      if (e.srf) return attr('srf', true, i + 1);
      if (e.traction) return attr('traction', true, i + 1);
      if (e.bool) return attr(e.bool, true, i + 1);
      if (e.age) return attr('age', e.age, i + 1);
      if (e.count) return attr('count', e.count, i + 1);
      if (e.severity) return attr('severity', e.severity, i + 1);
      if (e.depth) return attr('depth', e.depth, i + 1);
      if (e.status) return { kind: 'status', val: e.status, end: i + 1 };
      return null;
    }
    if (s.k === 'grade') return attr('grade', s.v, i + 1);
    let j = i, lead = false;
    while (isW(S[j], LEAD)) { if (AT_ON.has(S[j].w)) lead = true; j++; }
    const pos = readPosition(S, j, inFrame, lead);
    if (pos) return pos;
    const sz = readSize(S, j);
    if (sz) return sz;
    const n = S[j], nx = S[j + 1];
    if (n && n.k === 'num' && n.int && !n.signed && n.v >= 1 && n.v <= 30 && isLesionSpan(nx) && nx.e.plural) return attr('count', n.v, j + 1);
    if (j > i) return readMod(S, j, inFrame);
    return null;
  }

  /** "count fingers at 3 feet", "hand motion at face": the testing distance stays with the value. */
  function vaDistance(S, value, j) {
    const k = isW(S[j], AT_ON) ? j + 1 : j, n = S[k];
    if (W(n) === 'face' && k > j) return { value: value + ' at face', end: k + 1 };
    if (n && n.k === 'num' && !n.signed && n.v > 0 && DIST_UNIT[W(S[k + 1])]) return { value: value + ' at ' + fmtNum(n.v) + ' ' + DIST_UNIT[S[k + 1].w], end: k + 2 };
    return { value, end: j };
  }

  /** A value of a measurement field at span j: { value, end } or null. */
  function readValue(S, type, path, j) {
    const s = S[j];
    if (!s) return null;
    switch (type) {
      case 'va':
      case 'near': {
        if (s.k === 'frac') {
          const nx = S[j + 1];
          if (nx && nx.k === 'num' && nx.signed && nx.int !== false && Math.abs(nx.v) <= 4 && Math.abs(nx.v) >= 1) return { value: s.v + (nx.v < 0 ? '-' : '+') + Math.abs(nx.v), end: j + 2 };
          return { value: s.v, end: j + 1 };
        }
        if (R(s, 'vaval')) return vaDistance(S, s.e.vaval, j + 1);
        const w = W(s);
        if (w && /^[jn]\d+(\.\d+)?$/.test(w)) return { value: w.toUpperCase(), end: j + 1 };
        return null;
      }
      case 'iop':
        return s.k === 'num' && !s.signed && s.v >= 0 && s.v <= 80 ? { value: fmtNum(s.v), end: j + 1 } : null;
      case 'cdr': {
        if (!(s.k === 'num' && !s.signed && s.v >= 0 && s.v <= 1)) return null;
        let value = fmtNum(s.v), end = j + 1;
        const v2 = S[j + 2];
        if (isW(S[j + 1], set('by x over')) && v2 && v2.k === 'num' && !v2.signed && v2.v <= 1) { value += ' x ' + fmtNum(v2.v); end = j + 3; }
        return { value, end };
      }
      case 'number':
        return s.k === 'num' && !s.signed ? { value: fmtNum(s.v), end: j + 1 } : null;
      case 'mm':
        return s.k === 'num' && !s.signed && s.v > 0 && s.v <= 12 ? { value: fmtNum(s.v), end: j + 1 } : null;
      case 'interval': {
        if (s.k === 'num' && !s.signed && s.v > 0 && W(S[j + 1]) && DURATION[S[j + 1].w]) {
          const u = DURATION[S[j + 1].w];
          return { value: fmtNum(s.v) + ' ' + u + (s.v === 1 ? '' : 's'), end: j + 2 };
        }
        return null;
      }
      case 'grade': {
        if (s.k === 'grade') return { value: s.v, end: j + 1 };
        if (R(s, 'severity') === 'trace') return { value: 'trace', end: j + 1 };
        if (s.k === 'num' && s.int && !s.signed && s.v >= 0 && s.v <= 4) return { value: String(s.v), end: j + 1 };
        const w = W(s);
        if (w && ZERO_WORDS.has(w)) return { value: '0', end: j + 1 };
        if (w === 'grade') {
          const nx = S[j + 1];
          if (nx && nx.k === 'num' && nx.int && nx.v >= 0 && nx.v <= 4) return { value: String(nx.v), end: j + 2 };
          if (nx && nx.k === 'grade') return { value: nx.v, end: j + 2 };
          if (W(nx) && ROMAN[nx.w]) return { value: ROMAN[nx.w], end: j + 2 };
        }
        if (path === 'angle.vanHerick') {
          if (w && VH_WORDS.has(w)) return { value: w, end: j + 1 };
          if (w && ROMAN[w] && w !== 'i') return { value: ROMAN[w], end: j + 1 };
          if (R(s, 'bool') === 'shallow') return { value: 'shallow', end: j + 1 };
        }
        return null;
      }
      default:
        return null;
    }
  }

  const isGradeLike = s => !!s && (s.k === 'grade' || R(s, 'severity') === 'trace');

  /* ── The assembler: spans -> actions ─────────────────────────────────── */

  function assemble(t, S, ctx0) {
    const ctx = { eye: ctx0.eye || null, section: ctx0.section || null };
    let capture = null;
    const acts = [];
    const used = new Uint8Array(S.length);
    const mark = (a, b) => { for (let k = a; k < b && k < S.length; k++) used[k] = 1; };
    const unmark = (a, b) => { for (let k = a; k < b && k < S.length; k++) used[k] = 0; };
    const text = (a, b) => (b > a ? surface(t.slice(S[a].a, S[b - 1].b)) : '');
    const eyesOf = e => (e && EYE_LIST[e]) || [];
    const chartNow = () => (ctx.section === 'fundus' || ctx.section === 'anterior' ? ctx.section : null);
    let frame = null, pending = null, lastFrame = null;
    let aside = false;   // after a thing the grammar cannot name, the place words about it chart nothing
    let eyeSaid = false, framesOpened = 0, keySeen = false, madeField = false;

    const emit = a => acts.push(a);
    function context(i, extra) { emit(Object.assign({ kind: 'context', text: text(i, i + 1) }, extra)); }

    /** Which lesion an ambiguous word means here ("tear", "scar", "hemorrhage"), or null to treat it as an ordinary word. */
    function pickLesion(e) {
      if (e.lesion) return e.lesion;
      const c = e.lesionCtx;
      if (!c || !c.length) return null;
      const chart = chartNow();
      const on = c.filter(id => L[id].chart === chart);
      if (on.length) return on[0];
      if (e.strict || chart === 'fundus') return null;
      const fundus = c.filter(id => L[id].chart === 'fundus');
      if (fundus.length) return fundus[0];
      return chart === null ? c[0] : null;
    }

    /* findings */
    const newMods = a => ({ a, b: a, pos: null, quadrant: null, zone: null, ref: null, size: null, percent: null, status: null, attrs: {}, note: [] });
    const SLOT = { pos: 'pos', quadrant: 'quadrant', zone: 'zone', ref: 'ref', size: 'size', percent: 'percent' };
    /** Fill a slot of m; false when it is already taken (a soft extent gives way, and a correction overwrites). */
    function put(m, mod, overwrite) {
      if (mod.kind === 'attr') { m.attrs[mod.key] = mod.val; return true; }
      if (mod.kind === 'status') { m.status = mod.val; return true; }
      const slot = SLOT[mod.kind], held = m[slot];
      if (held != null && !overwrite && !(held.soft && !mod.val.soft)) return false;
      if (held && held.soft && held.word && !overwrite) m.note.unshift(held.word);   // "diffuse hemorrhages at 3": the clock places it
      m[slot] = mod.val;
      return true;
    }
    const hasWhere = m => !!(m.pos || m.quadrant || m.zone || m.ref);
    // what a mention of a charted lesion ("the tear") must add to become a finding of its own
    const hasDetail = m => hasWhere(m) || !!m.size || m.percent != null || Object.keys(m.attrs).length > 0;
    const hasAny = m => hasDetail(m) || !!m.status || m.note.length > 0;

    function addMod(mod, i) {
      if (frame) {
        const fix = frame.correcting;
        frame.correcting = false;
        if (put(frame.m, mod, fix)) { frame.b = Math.max(frame.b, mod.end); mark(i, mod.end); return; }
        closeFrame();   // that slot is taken: this modifier belongs to the next finding
      }
      if (!pending) pending = newMods(i);
      if (!put(pending, mod)) pending[SLOT[mod.kind]] = mod.val;
      pending.b = mod.end;
      mark(i, mod.end);
    }

    function withBefore(i) {
      let k = i - 1;
      while (k >= 0 && (isW(S[k], set('a an the some')) || isW(S[k], SIZE_ADJ))) k--;
      return isW(S[k], set('with'));
    }

    /** "the tear", "that large tear": named as something already known. */
    function definiteBefore(i) {
      let k = i - 1;
      while (k >= 0 && (isW(S[k], SIZE_ADJ) || (pending && k >= pending.a))) k--;
      return isW(S[k], DEFINITE);
    }

    /** "and a large PED", "with the": a new noun phrase begins at i. */
    function introduced(i) {
      let k = i - 1, article = false;
      while (k >= 0 && (isW(S[k], SIZE_ADJ) || isW(S[k], ARTICLE))) { if (isW(S[k], ARTICLE)) article = true; k--; }
      return article || isW(S[k], set('and with'));
    }

    /** "... with a large PED inferior to the fovea": a word the grammar cannot name, said with a place of its own. */
    function namesUnknown(i) {
      const w = S[i].w;
      if (IGNORE.has(w) || SIZE_ADJ.has(w) || AMEND_VERBS.has(w) || LEAD.has(w) || DIR_WORDS[w] || /ly$/.test(w)) return false;   // not adverbs ("slightly")
      // inside a finding not yet placed, an unknown word is only a note on it ("horseshoe tear rolled edge anterior to the equator")
      if (frame && !hasWhere(frame.m) && !introduced(i)) return false;
      let k = i + 1;
      while (isW(S[k], IGNORE) && !LEAD.has(S[k].w) && !FROM_BETWEEN.has(S[k].w)) k++;
      const mod = readMod(S, k, true);
      return !!mod && PLACE.has(mod.kind);
    }

    /** A sentence break or a new call-out (eye, key, lesion, negation) ends the words about an unknown thing. */
    const endsAside = s => (s.k === 'brk' ? s.w === '.' : s.k === 'p' && !!(s.e.eye || s.e.section || s.e.command || s.e.field || s.e.drug || s.e.lesion || s.e.lesionCtx || s.e.neg || s.e.yesmark));

    /** "we lasered", "I treated": a status word as the verb of a personal subject. */
    function narrated(i) {
      let k = i - 1;
      while (k >= 0 && isW(S[k], NARRATOR_SKIP)) k--;
      return isW(S[k], NARRATOR);
    }

    function openFrame(i, id) {
      const s = S[i];
      if (frame && frame.id === id) { frame.b = i + 1; mark(i, i + 1); return; }   // "PVD with Weiss ring": one finding
      if (frame && frame.correcting) {   // "horseshoe tear sorry operculated hole": the name is replaced, what was said about it stays
        Object.assign(frame, { id, b: i + 1, phrase: s.e.key, plural: !!s.e.plural, ambiguous: !s.e.lesion });
        ctx.section = L[id].chart; mark(i, i + 1); return;
      }
      if (frame && !hasWhere(frame.m) && definiteBefore(i) && nearBefore(i)) {    // "barrier laser around the tear": placed where that finding is
        frame.m.near = { types: updateTypes({ id, phrase: s.e.key, plural: !!s.e.plural }), cat: L[id].cat };
        frame.b = i + 1; mark(i, i + 1); return;
      }
      const link = frame && withBefore(i) ? frame : null;                          // "lattice with holes": they share one place
      if (link && ATTR_LESION[id] && link.id !== id) {                             // "hole with a small cuff of subretinal fluid"
        link.m.attrs[ATTR_LESION[id]] = true; link.b = i + 1; pending = null; mark(i, i + 1); return;
      }
      if (link) frame = null; else closeFrame();   // a linked finding is held until the one said with it closes
      const m = pending || newMods(i);
      pending = null;
      // an extent word in the lesion's own name ("encircling buckle") still gives its extent
      const ext = s.e.words.map(w => PHRASES.get(w)).find(e => e && e.full);
      if (ext && !m.pos) m.pos = { type: 'full', soft: true, word: null, named: true };
      frame = { id, a: Math.min(m.a, i), b: i + 1, m, eye0: ctx.eye, eye: null, sec0: chartNow(), phrase: s.e.key, plural: !!s.e.plural, ambiguous: !s.e.lesion, link, definite: definiteBefore(i) };
      framesOpened++;
      ctx.section = L[id].chart;
      mark(i, i + 1);
    }

    /** "around the tear", "over the break": a preposition of place right before a definite lesion name. */
    function nearBefore(i) {
      let k = i - 1;
      while (k >= 0 && (isW(S[k], SIZE_ADJ) || isW(S[k], DEFINITE))) k--;
      return isW(S[k], NEAR);
    }

    function updateTypes(fr) {
      const key = fr.plural && /s$/.test(fr.phrase) ? fr.phrase.slice(0, -1) : fr.phrase;
      const sn = sayNorm();
      const out = [fr.id];
      const cat = L[fr.id].cat;
      Object.keys(sn).forEach(id => {
        // "the detachment" is any detachment, never a posterior vitreous detachment: a longer name counts only within the same kind
        if (out.indexOf(id) < 0 && sn[id].some(p => p === key || (p.endsWith(' ' + key) && L[id].cat === cat))) out.push(id);
      });
      return out;
    }

    function buildFinding(fr, eye, h) {
      const def = L[fr.id], m = fr.m, p = m.pos;
      const loc = { clock: null, clockFrom: null, clockTo: null, full: false, zone: null, r: null, at: null, ref: null, quadrant: null };
      if (h != null) loc.clock = h;
      else if (p && p.type === 'clock') loc.clock = p.h;
      else if (p && p.type === 'range') { loc.clockFrom = p.from; loc.clockTo = p.to; }
      else if (p && p.type === 'full') loc.full = true;
      else if (p && p.type === 'half') {
        const c = geo.quadrantClock(eye, p.dir);
        loc.clockFrom = geo.normClock(c - 3); loc.clockTo = geo.normClock(c + 3); loc.quadrant = p.dir;
      }
      if (m.quadrant) {
        const qc = geo.quadrantClock(eye, m.quadrant);
        loc.quadrant = m.quadrant;
        if (loc.clockFrom != null && !loc.full) {
          if (!onArc(loc.clockFrom, loc.clockTo, qc)) { const x = loc.clockFrom; loc.clockFrom = loc.clockTo; loc.clockTo = x; }
        } else if (loc.clock == null && !loc.full) loc.clock = qc;
      }
      if (m.zone) loc.zone = (def.chart === 'anterior' ? m.zone.a : m.zone.f) || null;
      if (m.ref) {
        const r = { landmark: m.ref.landmark, dist: m.ref.dist, unit: m.ref.unit, dir: m.ref.dir == null ? null : m.ref.dir };
        if (m.ref.dirQ) r.dir = geo.quadrantClock(eye, m.ref.dirQ);
        loc.ref = r;
      }
      const attrs = Object.assign({}, m.attrs);
      if (m.percent != null) attrs.percent = m.percent;
      if (m.status) attrs.status = m.status;
      if (fr.plural && attrs.count == null && p && p.type === 'list') delete attrs.count;
      const size = m.size ? { w: m.size.w, h: m.size.h == null ? null : m.size.h, unit: m.size.unit } : null;
      if (m.near && !loc.clock && loc.clockFrom == null && !loc.full && !loc.zone && !loc.ref) loc.near = m.near;   // the store places it on the matching finding
      // a stray "o'clock" left behind by a number that is not a clock hour ("at 13 o'clock") is not a note
    return { eye, chart: def.chart, type: fr.id, loc, size, attrs, note: m.note.filter(w => w !== 'oclock').join(' '), text: text(fr.a, fr.b) };
    }

    function closeFrame() {
      const fr = frame;
      if (!fr) return;
      frame = null;
      settle(fr);
    }

    const shareWhere = (to, from) => { to.pos = from.pos; to.quadrant = from.quadrant; to.zone = from.zone; to.ref = from.ref; };

    /** Emit a closed frame (and first the one it was said "with"). */
    function settle(fr) {
      const m = fr.m, link = fr.link;
      if (link) {   // "lattice with atrophic holes inferotemporally": a place or an eye said once belongs to both
        if (!hasWhere(m)) shareWhere(m, link.m);
        else if (!hasWhere(link.m)) shareWhere(link.m, m);
        if (!fr.eye) fr.eye = link.eye;
        if (!link.eye) link.eye = fr.eye;
        settle(link);
      }
      lastFrame = fr;
      // a soft extent gives way to a quadrant or a landmark said with it ("bleb superiorly diffuse"); one in the lesion's name does not
      if (m.pos && m.pos.soft && !m.pos.named && (m.quadrant || m.ref)) { if (m.pos.word) m.note.unshift(m.pos.word); m.pos = null; }
      // an ambiguous word with nothing around it, outside an exam ("take a break"), charts nothing
      if (fr.ambiguous && !hasAny(m) && !fr.sec0 && !eyeSaid) { unmark(fr.a, fr.b); return; }
      const eye = fr.eye || fr.eye0;
      if (m.status && !hasWhere(m) && !m.size) {
        emit({ kind: 'update', eye: eye === 'OD' || eye === 'OS' ? eye : null, match: { types: updateTypes(fr), cat: L[fr.id].cat }, set: { status: m.status }, text: text(fr.a, fr.b) });
        return;
      }
      // "the laser went well", "the break is supported on the buckle": a mention of what is charted, not a new finding
      if (fr.definite && !hasDetail(m)) { unmark(fr.a, fr.b); return; }
      const es = eyesOf(eye);
      if (!es.length) { emit({ kind: 'unparsed', text: text(fr.a, fr.b), why: 'eye' }); return; }   // which eye? nothing is drawn until one is named
      capture = null;
      const hs = m.pos && m.pos.type === 'list' ? m.pos.hs : [null];
      es.forEach(e => hs.forEach(h => emit({ kind: 'finding', finding: buildFinding(fr, e, h), text: text(fr.a, fr.b) })));
    }

    /* fields */
    function emitField(path, eye, value, mode, txt) {
      const fd = F[path];
      if (fd.scope === 'patient') {
        emit({ kind: 'field', eye: null, path, value, mode, text: txt });
      } else {
        let es = eyesOf(eye);
        if (!es.length && DEFAULT_BOTH.has(path)) es = ['OD', 'OS'];
        if (!es.length) { emit({ kind: 'unparsed', text: txt }); return; }
        es.forEach(e => emit({ kind: 'field', eye: e, path, value, mode, text: txt }));
      }
      madeField = true;
      capture = fd.sticky ? path : null;
    }
    // rx components are not catalogue fields themselves
    function emitRx(path, eye, value, txt) {
      eyesOf(eye).forEach(e => emit({ kind: 'field', eye: e, path, value, mode: 'set', text: txt }));
      madeField = true; capture = null;
    }

    function endOrBreak(j) {
      while (isW(S[j], IGNORE)) j++;
      return j >= S.length || S[j].k === 'brk';
    }

    /** Spread values over eyes: an eye said before its value, after it, or not at all (two bare values = right, then left). */
    function assignEyes(items) {
      const iv = items.map((x, k) => (x.e ? -1 : k)).filter(k => k >= 0);
      const firstV = iv.length ? iv[0] : -1, lastV = iv.length ? iv[iv.length - 1] : -1;
      const firstE = items.findIndex(x => x.e);
      const out = [];
      let consumedTo = lastV;   // last item index this run owns
      if (firstE < 0) {
        const byPath = {};
        iv.forEach(k => { const p = items[k].path || '_'; (byPath[p] = byPath[p] || []).push(k); });
        Object.keys(byPath).forEach(p => {
          const ks = byPath[p];
          if (ks.length === 1) out.push({ k: ks[0], eye: ctx.eye });
          else ks.forEach((k, n) => out.push({ k, eye: n === 0 ? 'OD' : n === 1 ? 'OS' : null }));
        });
      } else if (firstE < firstV) {
        let cur = ctx.eye;
        items.forEach((x, k) => {
          if (k > lastV) return;
          if (x.e) cur = x.e; else out.push({ k, eye: cur });
        });
        ctx.eye = cur;
      } else {
        let prevEye = null;
        iv.forEach((k, n) => {
          const nextV = n + 1 < iv.length ? iv[n + 1] : items.length;
          let eye = null;
          for (let q = k + 1; q < nextV; q++) if (items[q].e) { eye = items[q].e; consumedTo = Math.max(consumedTo, q); break; }
          if (!eye) eye = prevEye && EYE_LIST[prevEye] && prevEye !== 'OU' ? (prevEye === 'OD' ? 'OS' : 'OD') : ctx.eye;
          out.push({ k, eye });
          prevEye = eye;
        });
        if (prevEye) ctx.eye = prevEye;
      }
      if (out.some(o => o.eye)) eyeSaid = eyeSaid || firstE >= 0;
      return { out, consumedTo };
    }

    function onValues(i, path, pre) {
      const fd = F[path], type = fd.type;
      const items = pre.map(x => ({ v: x.v, path, a: x.a, b: x.b }));
      const extras = [];
      let cur = path, j = i + 1;
      while (j < S.length) {
        const s = S[j];
        if (s.k === 'brk') { if (s.w === '.') break; j++; continue; }
        if (s.k === 'w' && VAL_SKIP.has(s.w)) { j++; continue; }
        if (R(s, 'correct')) { items.pop(); j++; continue; }   // "pressure 16 sorry 18"
        if (R(s, 'eye') && !R(s, 'field')) { items.push({ e: s.e.eye, a: j, b: j + 1 }); cur = path; j++; continue; }
        const f2 = R(s, 'field');
        if (f2 && f2 !== cur && F[f2].type === type && type !== 'grade') { cur = f2; j++; continue; }   // "pinhole 20/25"
        if (type === 'iop' && R(s, 'method')) { extras.push({ path: 'iop.method', value: s.e.method, a: j }); j++; continue; }
        if (type === 'iop' && s.k === 'time') { extras.push({ path: 'iop.time', value: s.v, a: j }); j++; continue; }
        const v = readValue(S, type, cur, j);
        if (!v) break;
        if (type === 'grade') {   // "2+ nuclear sclerosis 1+ cortical": a grade right before another grade key belongs to that key
          let q = v.end; while (isW(S[q], FILLER)) q++;
          const f3 = R(S[q], 'field');
          if (f3 && f3 !== cur && F[f3].type === 'grade' && items.some(x => !x.e)) break;
        }
        items.push({ v: v.value, path: cur, a: j, b: v.end });
        j = v.end;
      }
      if (!items.some(x => !x.e)) {
        // no value: the key only moves the section ("pressure is fine"); give the words back
        if (extras.length) return i + 1;
        return i + 1;
      }
      const { out, consumedTo } = assignEyes(items);
      // the run owns its key, everything up to its last value (and a trailing eye in eye-after mode) plus any method/time said with it;
      // a value said before the key ("3+ cells") ends before the key, so the key itself sets the floor
      let end = Math.max(i + 1, items[consumedTo] ? items[consumedTo].b : 0);
      extras.forEach(x => { if (x.a >= end - 1 || x.a < end) end = Math.max(end, x.a + 1); });
      const firstOwned = Math.min(i, ...items.filter(x => x.a !== undefined).map(x => x.a));
      const txt = text(firstOwned, end);
      const eyesUsed = new Set();
      out.forEach(o => {
        const x = items[o.k];
        emitField(x.path, o.eye, x.v, F[x.path].mode || 'set', txt);
        eyesOf(o.eye).forEach(e => eyesUsed.add(e));
        if (!o.eye && DEFAULT_BOTH.has(x.path)) { eyesUsed.add('OD'); eyesUsed.add('OS'); }
      });
      extras.forEach(x => eyesUsed.forEach(e => emit({ kind: 'field', eye: e, path: x.path, value: x.value, mode: 'set', text: txt })));
      mark(firstOwned, end);
      return end;
    }

    function onRx(i, path) {
      const items = [];
      let g = null, j = i + 1;
      const flush = () => { if (g) { items.push({ g, a: g.a, b: g.b }); g = null; } };
      while (j < S.length) {
        const s = S[j];
        if (s.k === 'brk') { if (s.w === '.') break; j++; continue; }
        if (R(s, 'eye') && !R(s, 'field')) { flush(); items.push({ e: s.e.eye, a: j, b: j + 1 }); j++; continue; }
        const w = W(s), nx = S[j + 1];
        if (w && RX_LABEL.has(w)) { j++; continue; }
        if (w === 'plano' || w === 'pl') { if (g && g.sph) flush(); g = g || { a: j }; g.sph = 'plano'; g.b = ++j; continue; }
        if (w && RX_AXIS.has(w) && g && g.sph && nx && nx.k === 'num' && nx.int && !nx.signed && nx.v <= 180) { g.axis = String(nx.v); j += 2; g.b = j; continue; }
        if (w === 'add' && g && nx && nx.k === 'num') { g.add = fmtDiopter(Math.abs(nx.v)); j += 2; g.b = j; continue; }
        if (s.k === 'frac' && g) { g.va = s.v; g.b = ++j; continue; }
        if (s.k === 'num') {
          if (g && g.cyl && !g.axis && s.int && !s.signed && s.v <= 180) { g.axis = String(s.v); g.b = ++j; continue; }
          if (g && g.sph && !g.cyl && (s.signed || !s.int)) { g.cyl = fmtDiopter(s.v); g.b = ++j; continue; }
          if ((s.signed || !s.int || s.v <= 20) && Math.abs(s.v) <= 30) { flush(); g = { a: j, sph: fmtDiopter(s.v) }; g.b = ++j; continue; }
        }
        break;
      }
      flush();
      if (!items.some(x => x.g)) return i + 1;
      const vitems = items.map(x => (x.g ? { v: x.g, path, a: x.a, b: x.b } : x));
      const { out, consumedTo } = assignEyes(vitems);
      const end = vitems[consumedTo] ? vitems[consumedTo].b : i + 1;
      const txt = text(i, end);
      out.forEach(o => {
        const gr = vitems[o.k].v;
        if (!o.eye) { emit({ kind: 'unparsed', text: txt }); return; }
        ['sph', 'cyl', 'axis', 'add', 'va'].forEach(part => { if (gr[part]) emitRx(path + '.' + part, o.eye, gr[part], txt); });
      });
      mark(i, end);
      return end;
    }

    function onYesNo(i, path, preset, startA) {
      let value = preset || 'yes', end = i + 1;
      if (!preset) {
        const n = S[i + 1];
        if (isW(n, YES_AFTER)) { value = 'yes'; end = i + 2; }
        else if (isW(n, NO_AFTER)) { value = 'no'; end = i + 2; }
        else if (R(n, 'neg') && n.e.key === 'no') {
          const after = S[i + 2], f2 = R(after, 'field');
          const listForm = f2 && F[f2].type === 'yesno' && (isW(S[i + 3], YES_AFTER) || isW(S[i + 3], NO_AFTER) || (R(S[i + 3], 'neg') && S[i + 3].e.key === 'no'));
          if (!after || after.k === 'brk' || listForm || !(f2 || isLesionSpan(after))) { value = 'no'; end = i + 2; }
        }
      }
      const a = startA == null ? i : startA;
      emitField(path, null, value, 'set', text(a, end));
      mark(a, end);
      return end;
    }

    /** "no holes, tears or detachment": the run of negated lesions starting at the negation at j; returns its end, or j if none. */
    function negLesionRun(j) {
      let k = j + 1, last = -1;
      while (k < S.length) {
        const s = S[k];
        if (isLesionSpan(s) && !s.e.field && pickLesion(s.e)) { last = k; k++; continue; }
        if (isW(s, LIST_JOIN) || isW(s, NEG_SKIP) || (s.k === 'brk' && s.w === ',') || R(s, 'neg')) { k++; continue; }
        break;
      }
      return last >= 0 ? last + 1 : j;
    }

    function onText(i, path) {
      const fd = F[path];
      let j = i + 1;
      while (j < S.length) {
        const s = S[j];
        if (s.k === 'brk') { if (s.w === '.') break; j++; continue; }
        if (s.k === 'p') {
          const e = s.e;
          if (e.neg) {
            const k = negLesionRun(j);
            if (k > j) { j = k; continue; }
            let q = j + 1; while (isW(S[q], NEG_SKIP)) q++;
            const nx = S[q];
            if (nx && nx.k === 'p' && (nx.e.field || nx.e.eye || nx.e.section || nx.e.command)) break;
            j++; continue;
          }
          if (e.eye || e.section || e.command || e.yesmark || e.drug || e.field) break;
          if ((e.lesion || e.lesionCtx) && pickLesion(e)) break;
        }
        if (isGradeLike(s)) { let q = j + 1; while (isW(S[q], FILLER)) q++; const f3 = R(S[q], 'field'); if (f3 && F[f3].type === 'grade') break; }
        j++;
      }
      let a = i + 1, b = j;
      while (a < b && (S[a].k === 'brk' || isW(S[a], TRIM))) a++;
      while (b > a && (S[b - 1].k === 'brk' || isW(S[b - 1], TRIM))) b--;
      if (a >= b) return SIGN.has(path) ? onSign(i, path) : i + 1;
      const value = FORMAT[path] ? FORMAT[path](text(a, b)) : text(a, b);
      let eye = ctx.eye, end = j;
      const nx = S[j];
      if (R(nx, 'eye') && (nx.e.eye === 'OU' || PREP_EYE.has(nx.e.words[0]) || endOrBreak(j + 1))) {   // "lids normal both eyes"
        eye = nx.e.eye; ctx.eye = eye; eyeSaid = true; context(j, { eye }); end = j + 1;
      }
      mark(i, end);
      // a sign found present needs its side; only its absence holds for both eyes
      if (SIGN.has(path) && eye !== 'OD' && eye !== 'OS' && !NO_AFTER.has(value)) { emit({ kind: 'unparsed', text: text(i, b) }); return end; }
      emitField(path, eye, value, fd.mode || 'set', text(i, b));
      return end;
    }

    /** A sign said by name ("right apd", "positive rapd left eye") is present, in the eye said with it. */
    function onSign(i, path) {
      let a = i, value = 'positive', eye = ctx.eye, end = i + 1;
      if (!used[i - 1] && isW(S[i - 1], YES_AFTER)) { a = i - 1; if (S[a].w === 'present') value = 'present'; }
      const nx = S[i + 1];
      if (R(nx, 'eye') && !R(nx, 'field')) { eye = nx.e.eye; ctx.eye = eye; eyeSaid = true; context(i + 1, { eye }); end = i + 2; }
      mark(a, end);
      if (eye !== 'OD' && eye !== 'OS') { emit({ kind: 'unparsed', text: text(a, end) }); return end; }   // a relative defect has a side
      emitField(path, eye, value, 'set', text(a, end));
      return end;
    }

    /** Does a new call-out start at span k? (used where a sentence break may end free text) */
    function startsCallout(k) {
      while (isW(S[k], IGNORE)) k++;
      const s = S[k];
      if (!s || s.k !== 'p') return false;
      const e = s.e;
      if (e.eye || e.section || e.field || e.command || e.drug) return true;
      if (e.neg || e.yesmark) { let q = k + 1; while (isW(S[q], NEG_SKIP) || isW(S[q], NEG_EXTRA)) q++; return !!R(S[q], 'field'); }
      return false;
    }

    function stopsVerbatim(j, path, patient) {
      const s = S[j];
      if (R(s, 'command')) return true;
      const f = R(s, 'field');
      if (f && HEADINGS.has(f)) return true;
      if (patient) {
        if (path.indexOf('history.') === 0) {
          if (f && f !== path && f.indexOf('history.') === 0) return true;
          if (R(s, 'neg') || R(s, 'yesmark')) { let q = j + 1; while (isW(S[q], NEG_SKIP) || isW(S[q], NEG_EXTRA)) q++; const f2 = R(S[q], 'field'); if (f2 && F[f2].type === 'yesno') return true; }
        }
        return false;
      }
      if (f && f !== path && (F[f].type !== 'text' || (F[f].capture === 'verbatim' && F[f].scope === 'eye'))) return true;
      if (R(s, 'section') && !f) return true;
      if (R(s, 'drug')) return true;
      return false;
    }

    function duration(a, b) {
      const count = s => !!s && s.k === 'num' && !s.signed && s.v > 0;
      for (let k = a; k < b; k++) {
        const s = S[k], nx = S[k + 1];
        // a range keeps both ends: "4 to 6 weeks", "4 or 6 weeks"
        if (k + 3 < b && count(s) && isW(nx, set('to or')) && count(S[k + 2]) && W(S[k + 3]) && DURATION[S[k + 3].w]) {
          return fmtNum(s.v) + ' ' + nx.w + ' ' + fmtNum(S[k + 2].v) + ' ' + DURATION[S[k + 3].w] + 's';
        }
        if (k + 1 < b && W(nx) && DURATION[nx.w]) {
          if (s.k === 'num' && !s.signed && s.v > 0) return fmtNum(s.v) + ' ' + DURATION[nx.w] + (s.v === 1 ? '' : 's');
          if (isW(s, set('a an one'))) return '1 ' + DURATION[nx.w];
        }
      }
      return null;
    }

    function onVerbatim(i, path) {
      const fd = F[path];
      const patient = fd.scope === 'patient';
      let eye = ctx.eye, explicit = false, segA = i + 1, j = i + 1;
      const segs = [];
      while (j < S.length) {
        const s = S[j];
        if (s.k === 'brk' && s.w === '.') { if (startsCallout(j + 1)) break; j++; continue; }
        if (stopsVerbatim(j, path, patient)) break;
        if (!patient && R(s, 'eye') && !R(s, 'field')) {
          segs.push({ eye, explicit, a: segA, b: j });
          eye = s.e.eye; explicit = true; eyeSaid = true; ctx.eye = eye; segA = j + 1;
          j++; continue;
        }
        j++;
      }
      segs.push({ eye, explicit, a: segA, b: j });
      const trimmed = segs.map(g => {
        let a = g.a, b = g.b;
        while (a < b && (S[a].k === 'brk' || isW(S[a], TRIM))) a++;
        while (b > a && (S[b - 1].k === 'brk' || isW(S[b - 1], TRIM))) b--;
        return Object.assign({}, g, { a, b });
      });
      // "oct dry right eye": an eye said last, with nothing after it, is the eye of what came before
      const last = trimmed[trimmed.length - 1], prev = trimmed[trimmed.length - 2];
      if (prev && last.a >= last.b && prev.a < prev.b && !prev.explicit) { prev.eye = last.eye; prev.explicit = true; }
      // a follow-up said to the patient ("see you in a bit") books nothing unless it names an interval
      const casual = S[i].e.words.some(w => YOU.has(w));
      let any = false;
      trimmed.forEach(g => {
        if (g.a >= g.b) return;
        let value = text(g.a, g.b);
        if (path === 'followUp') {
          const d = duration(g.a, g.b);
          if (!d && casual) return;
          value = d || value;
        }
        any = true;
        emitField(path, patient ? null : g.eye, value, fd.mode || 'set', text(i, g.b));
      });
      if (!any && casual) { unmark(i, i + 1); return i + 1; }
      if (!any) capture = fd.sticky ? path : capture;
      mark(i, j);
      return j;
    }

    /** "injection 6": the bare word injection with a whole number after it is the injection count. */
    function injectionCount(j) {
      const s = S[j], n = S[j + 1], after = S[j + 2];
      if (!(s && s.k === 'p' && s.e.key === 'injection' && n && n.k === 'num' && n.int && !n.signed && n.v >= 1)) return null;
      if (measureAt(after) || unitOf(after) || isW(after, DOSE)) return null;
      return { v: n.v, a: j, end: j + 2 };
    }

    function onDrug(i, drug, keyStart) {
      closeFrame();
      ctx.section = 'fundus';
      // the dose, the injection count and the injection key words said with the drug ("avastin injected", "eylea 2 mg injection 6")
      let j = i + 1, count = null;
      for (;;) {
        const c = injectionCount(j);
        if (c) { count = c; j = c.end; continue; }
        const s = S[j];
        if (s && ((s.k === 'num' && !s.signed) || isW(s, DOSE) || (s.k === 'p' && (s.e.key === 'injection' || (s.e.field && F[s.e.field].type === 'drug'))))) { j++; continue; }
        break;
      }
      let eye = ctx.eye, k = j;
      while (isW(S[k], DRUG_LEAD)) k++;
      if (R(S[k], 'eye') && !R(S[k], 'field')) { eye = S[k].e.eye; ctx.eye = eye; eyeSaid = true; context(k, { eye }); j = k + 1; }
      const a = keyStart == null ? i : keyStart;
      emitField('inj.drug', eye, drug, 'set', text(a, j));
      if (count) emitField('inj.number', eye, fmtNum(count.v), 'set', text(count.a, count.end));
      mark(a, j);
      return j;
    }

    function onDrugKey(i) {
      let k = i + 1;
      while (k < i + 5 && S[k] && !R(S[k], 'drug') && (S[k].k === 'w' || (S[k].k === 'p' && S[k].e.key === 'injection'))) k++;
      if (R(S[k], 'drug')) return onDrug(k, S[k].e.drug, i);
      return i + 1;
    }

    function onField(i) {
      const e = S[i].e;
      if (e.drug && !e.field) return onDrug(i, e.drug);
      const path = e.field, fd = F[path];
      closeFrame();
      keySeen = true;
      if (fd.section) ctx.section = fd.section;
      mark(i, i + 1);
      if (fd.capture === 'verbatim') return onVerbatim(i, path);
      switch (fd.type) {
        case 'rx': return onRx(i, path);
        case 'yesno': return onYesNo(i, path);
        case 'drug': return onDrugKey(i);
        case 'text': {
          if (path === 'pupil.reaction' && S[i + 1] && S[i + 1].k === 'num' && readValue(S, 'mm', 'pupil.size', i + 1)) return onValues(i, 'pupil.size', []);
          return onText(i, path);
        }
        default: return onValues(i, path, []);
      }
    }

    function onNeg(i) {
      let j = i + 1;
      while (S[j] && (isW(S[j], NEG_SKIP) || isW(S[j], NEG_EXTRA) || R(S[j], 'yesmark'))) j++;
      const s = S[j];
      if (!s || s.k !== 'p') return i;
      const e = s.e;
      const lid = (e.lesion || e.lesionCtx) ? pickLesion(e) : null;
      if (e.field && !(lid && L[lid].chart === chartNow())) {
        const fd = F[e.field];
        closeFrame();
        keySeen = true;
        if (fd.section) ctx.section = fd.section;
        if (fd.type === 'yesno') {
          let k = j, end = onYesNo(j, e.field, 'no', i);
          for (;;) {   // "no diabetes or hypertension"
            let m = end;
            while (isW(S[m], LIST_JOIN) || (S[m] && S[m].k === 'brk' && S[m].w === ',')) m++;
            const f2 = R(S[m], 'field');
            if (m > end && f2 && F[f2].type === 'yesno') { k = m; end = onYesNo(k, f2, 'no', end); continue; }
            return end;
          }
        }
        if (fd.type === 'grade') return onValues(j, e.field, [{ v: '0', a: i, b: j }]);
        if (fd.type === 'text' && fd.scope === 'eye') { emitField(e.field, ctx.eye, 'none', 'set', text(i, j + 1)); mark(i, j + 1); return j + 1; }
        if (fd.type === 'text' || fd.capture === 'verbatim') { emitField(e.field, null, 'none', 'set', text(i, j + 1)); mark(i, j + 1); return j + 1; }
        return i;
      }
      const end = negLesionRun(i);
      if (end <= i) return i;
      closeFrame();
      let first = null;
      for (let k = i; k < end; k++) if (isLesionSpan(S[k]) && pickLesion(S[k].e)) { first = pickLesion(S[k].e); break; }
      const home = CH.catHome && CH.catHome[L[first].cat];
      const txt = text(i, end);
      const es = eyesOf(ctx.eye);
      if (!home || !es.length) { emit({ kind: 'unparsed', text: txt }); mark(i, end); return end; }
      es.forEach(eye => emit({ kind: 'field', eye, path: home, value: txt, mode: 'append', text: txt }));
      madeField = true; capture = null;
      mark(i, end);
      return end;
    }

    function onYesMark(i) {
      let j = i + 1;
      while (isW(S[j], NEG_SKIP)) j++;
      const f = R(S[j], 'field');
      if (f && F[f].type === 'yesno') { closeFrame(); keySeen = true; return onYesNo(j, f, 'yes', i); }
      if (isLesionSpan(S[j]) && pickLesion(S[j].e)) {   // "history of retinal detachment" is ocular history, not today's finding
        closeFrame(); keySeen = true;
        let end = j + 1;
        while (S[end] && R(S[end], 'eye')) end++;
        emitField('history.ocular', null, text(j, end), 'append', text(i, end));
        mark(i, end);
        return end;
      }
      return i;
    }

    function onPreGrade(i) {
      let j = i + 1;
      while (isW(S[j], FILLER)) j++;
      const f = R(S[j], 'field');
      if (f && F[f].type === 'grade') {
        closeFrame(); keySeen = true;
        if (F[f].section) ctx.section = F[f].section;
        const v = readValue(S, 'grade', f, i);
        return onValues(j, f, [{ v: v ? v.value : S[i].v, a: i, b: i + 1 }]);
      }
      return i;
    }

    function onEvery(i) {
      const v = readValue(S, 'interval', 'inj.interval', i + 1);
      if (!v) return i;
      closeFrame(); keySeen = true;
      emitField('inj.interval', ctx.eye, v.value, 'set', text(i, v.end));
      mark(i, v.end);
      return v.end;
    }

    function onEye(i) {
      const eye = S[i].e.eye;
      eyeSaid = true;
      const trailing = PREP_EYE.has(S[i].e.words[0]) || eye === 'OU' || endOrBreak(i + 1);
      // an eye right after a finding is its eye; so is the next eye said after a finding that has none from context
      if (frame && !frame.eye && (trailing || !frame.eye0)) { frame.eye = eye; frame.b = i + 1; }
      else {
        closeFrame();
        if (trailing && pending && hasWhere(pending) && lastFrame) pending.eye = eye;   // "... and from 4 to 5 left eye"
      }
      ctx.eye = eye;
      capture = null;
      context(i, { eye });
      mark(i, i + 1);
      return i + 1;
    }

    function onCommand(i) {
      const name = S[i].e.command;
      closeFrame();
      if (name === 'switch_eye') {
        ctx.eye = ctx.eye === 'OD' ? 'OS' : 'OD';
        eyeSaid = true;
        context(i, { eye: ctx.eye });
      } else emit({ kind: 'command', name, text: text(i, i + 1) });
      mark(i, i + 1);
      return i + 1;
    }

    /** "IRF and SRF on OCT": a verbatim eye field named last, after "on", holds what was said before it in that sentence. */
    function trailingKey() {
      const stop = x => (x.k === 'brk' && x.w === '.') || (x.k === 'p' && !!(x.e.eye || x.e.section || x.e.command || x.e.field || x.e.drug));
      for (let k = 1; k < S.length; k++) {
        const f = R(S[k], 'field');
        if (!f || F[f].capture !== 'verbatim' || F[f].scope !== 'eye') continue;
        let on = k - 1;
        while (isW(S[on], THE)) on--;
        if (!isW(S[on], ON_KEY)) continue;
        let end = k + 1;
        if (R(S[end], 'eye') && !R(S[end], 'field')) end++;
        if (!endOrBreak(end)) continue;
        let a = on;
        while (a > 0 && !stop(S[a - 1])) a--;
        while (a < on && isW(S[a], IGNORE)) a++;
        if (a < on) return { a, on, key: k, end };
      }
      return null;
    }
    function onTrailingKey(tk) {
      closeFrame();
      const path = R(S[tk.key], 'field'), fd = F[path];
      keySeen = true;
      if (fd.section) ctx.section = fd.section;
      let eye = ctx.eye;
      if (tk.end > tk.key + 1) { eye = S[tk.key + 1].e.eye; ctx.eye = eye; eyeSaid = true; context(tk.key + 1, { eye }); }
      emitField(path, eye, text(tk.a, tk.on), fd.mode || 'set', text(tk.a, tk.end));
      mark(tk.a, tk.end);
      return tk.end;
    }
    const tk = trailingKey();

    /* the walk */
    let i = 0;
    while (i < S.length) {
      const s = S[i];
      const e = s.k === 'p' ? s.e : null;
      if (aside && endsAside(s)) aside = false;
      if (s.k === 'brk') { if (s.w === '.') closeFrame(); i++; continue; }
      if (tk && i === tk.a) { i = onTrailingKey(tk); continue; }
      if (e && e.command) { i = onCommand(i); continue; }
      if (e && e.eye) { i = onEye(i); continue; }
      if (e && e.section && !e.field && !e.lesion && !e.lesionCtx) {
        closeFrame(); ctx.section = e.section; capture = null; context(i, { section: e.section }); mark(i, i + 1); i++;
        if (R(S[i], 'bool')) i++;   // "retina flat": the state of the retina, not of a lesion said next or before
        continue;
      }
      if (e && e.neg) { const n = onNeg(i); if (n > i) { i = n; continue; } mark(i, i + 1); i++; continue; }
      if (e && e.yesmark) { const n = onYesMark(i); if (n > i) { i = n; continue; } }
      if (isGradeLike(s)) { const n = onPreGrade(i); if (n > i) { i = n; continue; } }
      if (isW(s, EVERY)) { const n = onEvery(i); if (n > i) { i = n; continue; } }
      if (e && (e.field || e.drug || e.lesion || e.lesionCtx)) {
        const lid = (e.lesion || e.lesionCtx) ? pickLesion(e) : null;
        if (lid && (!(e.field || e.drug) || L[lid].chart === chartNow())) { openFrame(i, lid); i++; continue; }
        if (e.field || e.drug) { i = onField(i); continue; }
        if (e.strict) {   // "injection" outside the slit-lamp exam: not conjunctival injection, but "injection 6" is the count
          if (injectionCount(i)) { closeFrame(); keySeen = true; ctx.section = F['inj.number'].section; i = onValues(i, 'inj.number', []); continue; }
          mark(i, i + 1); i++; continue;
        }
      }
      if (e && e.method) {   // "Goldmann 15 and 16"
        closeFrame(); keySeen = true;
        const end = onValues(i, 'iop.value', []);
        if (end > i + 1) {
          eyesOf(ctx.eye).length;
          acts.filter(a => a.kind === 'field' && a.path === 'iop.value' && !a._m).forEach(a => { a._m = 1; emit({ kind: 'field', eye: a.eye, path: 'iop.method', value: e.method, mode: 'set', text: a.text }); });
          i = end; continue;
        }
      }
      if (e && e.correct) { if (frame) frame.correcting = true; mark(i, i + 1); i++; continue; }
      if (aside) { const m = readMod(S, i, true); i = m ? m.end : i + 1; continue; }   // its place is its own, never the last finding's
      if (s.k === 'w' && namesUnknown(i)) { aside = true; if (pending) { unmark(pending.a, pending.b); pending = null; } i++; continue; }
      const mod = readMod(S, i, !!frame);
      if (mod && mod.kind === 'status' && narrated(i)) { i = mod.end; continue; }   // "we lasered that tear": what was done, not a status
      if (mod) { addMod(mod, i); i = mod.end; continue; }
      if (s.k === 'w' && SIZE_ADJ.has(s.w)) {   // "with a small cuff": an adjective after "with" describes what follows
        const own = frame && !withBefore(i);
        const m = own ? frame.m : (pending = pending || newMods(i));
        m.note.push(s.w); if (own) frame.b = Math.max(frame.b, i + 1); else pending.b = i + 1;
        mark(i, i + 1); i++; continue;
      }
      if (frame && s.k === 'w' && !IGNORE.has(s.w)) { frame.m.note.push(s.w); frame.b = i + 1; mark(i, i + 1); i++; continue; }
      i++;
    }
    closeFrame();

    /** Spans nothing has used and that are more than filler: what was not understood. */
    function leftover() {
      const left = [];
      for (let k = 0; k < S.length; k++) {
        const s = S[k];
        if (used[k] || s.k === 'brk') continue;
        if (s.k === 'w' && IGNORE.has(s.w)) continue;
        if (s.k === 'p' && (s.e.neg || s.e.strict)) continue;
        left.push(k);
      }
      return left;
    }

    // modifiers left waiting for a lesion
    if (pending && hasAny(pending)) {
      const p = pending;
      pending = null;
      // said on their own they amend the last finding, but not beside words the grammar does not know:
      // "large PED inferior to the fovea" names a lesion it cannot chart, and must not move the last one
      const stray = leftover();
      if (!framesOpened && !keySeen && stray.every(k => isW(S[k], AMEND_VERBS))) {
        stray.forEach(k => mark(k, k + 1));   // "actually make that 3 o'clock"
        const loc = {};
        if (p.pos) {
          if (p.pos.type === 'clock') loc.clock = p.pos.h;
          else if (p.pos.type === 'list') loc.clock = p.pos.hs[0];
          else if (p.pos.type === 'range') { loc.clockFrom = p.pos.from; loc.clockTo = p.pos.to; }
          else if (p.pos.type === 'full') loc.full = true;
          else if (p.pos.type === 'half') loc.half = p.pos.dir;
        }
        if (p.quadrant) loc.quadrant = p.quadrant;
        if (p.ref) loc.ref = Object.assign({}, p.ref);
        const patch = { loc };
        if (p.zone) { loc.zone = chartNow() === 'anterior' ? (p.zone.a || p.zone.f) : (p.zone.f || p.zone.a); patch.zones = p.zone; }
        if (p.size) patch.size = { w: p.size.w, h: p.size.h, unit: p.size.unit };
        const attrs = Object.assign({}, p.attrs);
        if (p.percent != null) attrs.percent = p.percent;
        if (p.status) attrs.status = p.status;
        if (Object.keys(attrs).length) patch.attrs = attrs;
        if (p.note.length) patch.note = p.note.join(' ');
        emit({ kind: 'amend', patch, text: text(p.a, p.b) });
      } else if (lastFrame && hasWhere(p)) {
        // "lattice from 10 to 12 and from 2 to 4": another of the same
        frame = { id: lastFrame.id, a: p.a, b: p.b, m: p, eye0: lastFrame.eye || lastFrame.eye0, eye: p.eye || null, sec0: lastFrame.sec0, phrase: lastFrame.phrase, plural: lastFrame.plural, ambiguous: false, link: null };
        closeFrame();
      } else unmark(p.a, p.b);
    }

    // second person outside a catalogue phrase or a verbatim capture: those sentences were said to the patient
    const told = [];
    S.forEach((s, k) => { if (!used[k] && isW(s, YOU) && !isW(S[k - 1], THANK)) told.push(k); });
    if (told.length) return { told };

    // whatever was not understood, said once
    const left = leftover();
    if (left.length) emit({ kind: 'unparsed', text: surface(left.map(k => t.slice(S[k].a, S[k].b).join(' '))) });

    acts.forEach(a => { delete a._m; });
    return { actions: acts, ctx: { eye: ctx.eye, section: ctx.section, capture } };
  }

  /* ── Entry points ───────────────────────────────────────────────────── */

  function firstMeaningful(S) {
    let k = 0;
    while (k < S.length && (S[k].k === 'brk' || isW(S[k], IGNORE))) k++;
    return k;
  }

  /** While an assessment or plan is being dictated, only an eye, section, heading, drug or command starts something new. */
  function startsFresh(S) {
    // "with PVR grade B", "and early cataract", "due to ...": a sentence that opens by joining on carries the dictation on
    let k = 0;
    while (k < S.length && S[k].k === 'brk') k++;
    if (isW(S[k], CONTINUES) || (S[k] && S[k].k === 'p' && CONTINUES.has(S[k].e.words[0]) && !S[k].e.command)) return false;
    const s = S[firstMeaningful(S)];
    return !!s && s.k === 'p' && !!(s.e.eye || s.e.section || s.e.field || s.e.command || s.e.drug);
  }
  const CONTINUES = set('with and also plus but which secondary due complicated associated including especially although');

  /** Only the spoken commands of an utterance that otherwise charts nothing. */
  function commandsIn(S, tokens) {
    return S.filter(s => R(s, 'command')).map(s => ({ kind: 'command', name: s.e.command, text: surface(tokens.slice(s.a, s.b)) }));
  }

  /** Questions to the patient ("how are the kids", "do you have diabetes") chart nothing. */
  function isQuestion(S) {
    let k = 0;
    while (k < S.length && (S[k].k === 'brk' || isW(S[k], set('so okay ok um uh and well alright')))) k++;
    const a = S[k], b = S[k + 1];
    const w = a && a.k === 'w' ? a.w : a && a.k === 'p' ? a.e.words[0] : null;
    const w2 = b && b.k === 'w' ? b.w : b && b.k === 'p' ? b.e.words[0] : null;
    if (!w) return false;
    if (QSTART.has(w) && !(a.k === 'p' && (a.e.field || a.e.lesion))) return true;
    return QAUX.has(w) && QSUBJ.has(w2);
  }

  /** Normalised tokens -> { actions, ctx }. */
  function parseTokens(tokens, c0) {
    const same = () => ({ eye: c0.eye, section: c0.section, capture: c0.capture });
    const S = tag(tokens);
    if (!S.some(s => s.k !== 'brk')) return { actions: [], ctx: same() };
    const u = S.findIndex(s => R(s, 'command') === 'undo' || R(s, 'command') === 'redo');
    if (u >= 0) {
      // "horseshoe tear at 3 o'clock oh scratch that": a retraction after something said in the same breath takes back
      // only that, so the previous utterance stands; whatever follows it is dictated afresh
      if (S[u].e.command === 'undo' && S.slice(0, u).some(s => s.k !== 'brk' && !isW(s, IGNORE))) return parseTokens(tokens.slice(S[u].b), c0);
      return { actions: [{ kind: 'command', name: S[u].e.command, text: surface(tokens.slice(S[u].a, S[u].b)) }], ctx: same() };
    }
    if (c0.capture && F[c0.capture] && !startsFresh(S)) {
      const v = surface(tokens);
      return { actions: [{ kind: 'field', eye: null, path: c0.capture, value: v, mode: 'append', text: v }], ctx: same() };
    }
    if (isQuestion(S)) return { actions: commandsIn(S, tokens), ctx: { eye: c0.eye, section: c0.section, capture: null } };
    const r = assemble(tokens, S, c0);
    if (!r.told) return r;
    // a sentence said to the patient ("you might see some floaters", "your right eye is doing fine") charts nothing and
    // moves nothing; with no punctuation from the recogniser that is the whole utterance, but a macro's call-outs stand apart
    const told = new Set();
    r.told.forEach(k => {
      let a = k, b = k;
      while (a > 0 && !(S[a - 1].k === 'brk' && S[a - 1].w === '.')) a--;
      while (b < S.length && !(S[b].k === 'brk' && S[b].w === '.')) b++;
      for (let x = a; x < b; x++) told.add(x);
    });
    const cmds = commandsIn(S.filter((s, x) => told.has(x)), tokens);
    const rest = [];
    S.forEach((s, x) => { if (!told.has(x)) rest.push(...tokens.slice(s.a, s.b)); });
    if (!rest.some(w => !isBreak(w))) return { actions: cmds, ctx: { eye: c0.eye, section: c0.section, capture: null } };
    const r2 = parseTokens(rest, c0);
    return { actions: cmds.concat(r2.actions), ctx: r2.ctx };
  }

  P.parse = function (text, ctx) {
    const c0 = Object.assign({ eye: null, section: null, capture: null }, ctx || {});
    let normalized = '';
    try {
      const tokens = prep(text);
      normalized = tokens.filter(w => !isBreak(w)).join(' ');
      const r = parseTokens(tokens, c0);
      return { actions: r.actions, ctx: r.ctx, normalized };
    } catch (err) {
      return { actions: [{ kind: 'unparsed', text: String(text == null ? '' : text) }], ctx: { eye: c0.eye, section: c0.section, capture: c0.capture }, normalized };
    }
  };


  buildTables();
  if (typeof module !== 'undefined' && module.exports) module.exports = CH;
})(typeof window !== 'undefined' ? window : globalThis);
