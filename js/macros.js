/* iClock — each doctor's own shorthand.
 *
 * Two personal layers sit in front of the grammar:
 *   corrections — fix what the recogniser mishears ("lettuce" → "lattice")
 *   macros      — a phrase the doctor already says to the patient expands into
 *                 a set of call-outs ("your left eye looks good" → a normal
 *                 fundus exam for the left eye)
 * A macro's expansion is written in the same call-out language the doctor
 * speaks, so anything that can be dictated can be put in a macro.
 * Use {eye} in a trigger to capture "right eye / left eye / both eyes" and
 * {eye} in the expansion to put it back. */
(function (root) {
  'use strict';
  const CH = (root.CH = root.CH || {});
  const M = (CH.macros = {});

  // "your left eye looks good": the possessive goes with the trigger, so nothing is left over
  const EYE_RX = '(?:(?:your|the|their|his|her)\\s+)?(right eye|left eye|both eyes|right|left|od|os|ou)';
  const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /** Lower-case, drop apostrophes, turn commas and other marks into spaces; keeps . / : + - for numbers. */
  M.plain = function (text) {
    return String(text == null ? '' : text)
      .toLowerCase()
      .replace(/[’‘'`]/g, '')
      .replace(/[^a-z0-9.\/:+\-%\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  };

  function triggerRegex(trigger) {
    const parts = M.plain(trigger.replace(/\{eye\}/g, ' EYESLOT ')).split(' ').filter(Boolean);
    const body = parts.map(p => (p === 'eyeslot' ? EYE_RX : esc(p))).join('[\\s.]+');
    return new RegExp('(^|[^a-z0-9])' + body + '(?![a-z0-9])', 'g');
  }

  M.starters = function () {
    return {
      macros: [
        { id: 'm1', name: 'Otherwise healthy', enabled: true, triggers: ['otherwise healthy', 'no other health problems'], expansion: 'no diabetes. no hypertension. no heart disease. other medical conditions none.' },
        { id: 'm2', name: 'Eye looks good', enabled: true, triggers: ['{eye} looks good', '{eye} looks healthy', '{eye} looks great', '{eye} is healthy'], expansion: '{eye}. fundus. vitreous clear. disc pink and sharp. macula flat. vessels normal. periphery flat 360 no holes or tears.' },
        { id: 'm3', name: 'Front of the eye normal', enabled: true, triggers: ['front of the eye looks good', 'front of the eye is normal', 'anterior segment normal', 'anterior segment unremarkable'], expansion: 'anterior segment. lids normal. conjunctiva white and quiet. cornea clear. anterior chamber deep and quiet. iris flat. lens clear.' },
        { id: 'm4', name: 'Standard injection', enabled: true, triggers: ['standard injection', 'usual injection', 'injection as usual'], expansion: 'injection site inferotemporal 3.5 mm from the limbus. injection note povidone iodine prep, lid speculum, 30 gauge needle, no complications, optic nerve perfused.' },
        { id: 'm5', name: 'Standard dilation', enabled: true, triggers: ['standard dilation', 'usual drops'], expansion: 'dilated with tropicamide 1% and phenylephrine 2.5%.' },
        { id: 'm6', name: 'Depressed exam', enabled: true, triggers: ['depressed exam', 'scleral depression done'], expansion: 'examined with indirect ophthalmoscopy and 360 scleral depression.' },
        { id: 'm7', name: 'See you in a year', enabled: true, triggers: ['see you in a year', 'see you next year'], expansion: 'follow up in 12 months.' },
      ],
      corrections: [
        ['lettuce', 'lattice'], ['latice', 'lattice'], ['lattice work', 'lattice'],
        ['vice ring', 'weiss ring'], ['wise ring', 'weiss ring'], ['weis ring', 'weiss ring'],
        ['eye lea', 'eylea'], ['i lea', 'eylea'], ['aylea', 'eylea'], ['isle ea', 'eylea'],
        ['the bismo', 'vabysmo'], ['vabismo', 'vabysmo'],
        ['at the aura', 'at the ora'], ['near the aura', 'near the ora'], ['aura serrata', 'ora serrata'], ['or a serrata', 'ora serrata'],
        ['mac on', 'macula on'], ['mac off', 'macula off'], ['macular on', 'macula on'], ['macular off', 'macula off'],
        ['retinal whole', 'retinal hole'], ['atrophic whole', 'atrophic hole'], ['operculated whole', 'operculated hole'], ['macular whole', 'macular hole'],
        ['horseshoe tier', 'horseshoe tear'], ['retinal tier', 'retinal tear'], ['flap tier', 'flap tear'],
        ['cup to disk', 'cup to disc'], ['high fema', 'hyphema'], ['hi fema', 'hyphema'],
        ['o c t', 'oct'], ['p v d', 'pvd'], ['tono pen', 'tonopen'],
      ].map(p => ({ heard: p[0], meant: p[1] })),
    };
  };

  /**
   * Apply corrections, then macros.
   * Returns { text, used: [macro names], corrected: [{heard, meant}] }.
   * When nothing applies the original text comes back untouched.
   */
  M.expand = function (text, profile) {
    const out = { text: String(text == null ? '' : text), used: [], corrected: [] };
    if (!profile) return out;
    let plain = M.plain(out.text);
    let changed = false;

    (profile.corrections || []).forEach(c => {
      if (!c || !c.heard || !c.meant) return;
      const rx = new RegExp('(^|[^a-z0-9])' + M.plain(c.heard).split(' ').map(esc).join('\\s+') + '(?![a-z0-9])', 'g');
      if (rx.test(plain)) {
        rx.lastIndex = 0;
        plain = plain.replace(rx, (m, pre) => pre + M.plain(c.meant));
        out.corrected.push({ heard: c.heard, meant: c.meant });
        changed = true;
      }
    });

    // longest trigger first, so "front of the eye looks good" beats a shorter overlap
    const entries = [];
    (profile.macros || []).forEach(m => {
      if (!m || m.enabled === false || !m.expansion) return;
      (m.triggers || []).forEach(t => { if (M.plain(t)) entries.push({ m, t, len: M.plain(t).length }); });
    });
    entries.sort((a, b) => b.len - a.len);
    entries.forEach(({ m, t }) => {
      const rx = triggerRegex(t);
      if (!rx.test(plain)) return;
      rx.lastIndex = 0;
      const hasSlot = /\{eye\}/.test(t);
      plain = plain.replace(rx, function (match, pre, eye) {
        const eyeWord = hasSlot ? eye : '';
        let exp = m.expansion.replace(/\{eye\}/g, eyeWord || '');
        exp = exp.replace(/^\s*\.\s*/, '');
        return pre + ' . ' + exp + ' . ';
      });
      if (out.used.indexOf(m.name) < 0) out.used.push(m.name);
      changed = true;
    });

    // collapse the sentence breaks the expansion added, but never the point in a number such as 2.5
    if (changed) out.text = plain.replace(/\s+/g, ' ').replace(/\s*\.(?!\d)\s*(?:\.(?!\d)\s*)*/g, '. ').replace(/^\.\s*/, '').trim();
    return out;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = CH;
})(typeof window !== 'undefined' ? window : globalThis);
