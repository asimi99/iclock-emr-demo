/* iClock — shared contract.
 *
 * Everything the other modules agree on lives here: the record shape, the
 * lesion and field catalogues (with the phrases a clinician says for each),
 * the chart geometry, and the resolver that turns a spoken location
 * ("2 o'clock, anterior to the equator") into chart coordinates.
 *
 * Loaded as a classic script in the browser (window.CH) and with require()
 * in node tests (globalThis.CH).
 *
 * ── Shapes ────────────────────────────────────────────────────────────────
 *
 * Finding (one drawn lesion):
 *   { id, eye: 'OD'|'OS', chart: 'fundus'|'anterior', type: <key of CH.lesions>,
 *     loc: {
 *       clock:     number|null   // centre, clock hours, 0 < h <= 12 (12 = superior, 1.5 = 1:30)
 *       clockFrom: number|null   // extent, always read CLOCKWISE from → to
 *       clockTo:   number|null
 *       full:      boolean       // 360 degrees
 *       zone:      string|null   // key of CH.zones[chart]
 *       r:         number|null   // explicit radial override (fundus: fraction of chart radius; anterior: mm from corneal centre)
 *       at:        'fovea'|'disc'|null
 *       ref:       { landmark: 'disc'|'fovea'|'ora'|'equator'|'limbus', dist: number, unit: 'DD'|'mm',
 *                    dir: 'anterior'|'posterior'|'inside'|'outside'|number(clock)|null } | null
 *       quadrant:  string|null   // the word used, e.g. 'superotemporal' (kept for the written note)
 *     },
 *     size:  { w: number, h: number|null, unit: 'DD'|'mm'|'ch' } | null,   // ch = clock hours
 *     attrs: { status?, grade?, severity?, maculaOn?, count?, srf?, elevated?, pigmented?,
 *              bullous?, depth?, height?, traction?, percent? (gas fill), ... },
 *     note:  string,             // free words that were said but not structured
 *     text:  string,             // the source phrase, verbatim (provenance)
 *     assumed: string[]          // which parts were NOT said and were defaulted: 'zone', 'clock', 'extent', 'size'
 *   }
 *
 * Action (what the parser emits; the store applies them):
 *   { kind: 'context', eye?: 'OD'|'OS'|'OU', section?: 'fundus'|'anterior'|'exam'|'history', text }
 *   { kind: 'finding', finding: <Finding without id>, text }
 *   { kind: 'field',   eye: 'OD'|'OS'|null, path: <key of CH.fields>, value: string, mode: 'set'|'append', text }
 *   { kind: 'amend',   patch: { loc?, size?, attrs?, note? }, text }      // modifiers said with no lesion: applies to the last finding
 *   { kind: 'update',  eye: 'OD'|'OS'|null, match: { types?: string[], cat?: string }, set: { status: string }, text }
 *   { kind: 'command', name: <key of CH.commands>, args?: object, text }
 *   { kind: 'unparsed', text }
 *
 * Parser context (carried between utterances):
 *   { eye: 'OD'|'OS'|'OU'|null, section: 'fundus'|'anterior'|'exam'|'history'|null,
 *     capture: <path of a sticky verbatim field still being dictated>|null }
 */
(function (root) {
  'use strict';
  const CH = (root.CH = root.CH || {});
  CH.VERSION = '0.1.0';

  /* ── Inks ─────────────────────────────────────────────────────────────────
   * Charts are drawn on paper in both themes, like a scanned drawing, so the
   * conventional colour code keeps its meaning. */
  CH.ink = {
    red: '#cf2a27',
    blue: '#1d4ed8',
    green: '#15803d',
    brown: '#7c4a1e',
    yellow: '#e0a800',
    black: '#1c1917',
    orange: '#e2711d',
    paper: '#fffdf8',
    line: '#57534e',
    faint: '#d6d3d1',
  };

  CH.colourCode = {
    fundus: [
      { ink: 'red', means: 'Attached retina, arterioles, retinal haemorrhage, new vessels, the open centre of a break' },
      { ink: 'blue', means: 'Detached retina, veins, outline of breaks, lattice (hatched), retinoschisis' },
      { ink: 'green', means: 'Opacities in the media: vitreous haemorrhage, PVD, floaters, asteroid' },
      { ink: 'brown', means: 'Choroidal pigment and lesions: naevus, melanoma' },
      { ink: 'yellow', means: 'Exudate, drusen, oedema, cotton-wool spots' },
      { ink: 'black', means: 'Retinal pigment: laser and cryo scars, demarcation lines, CHRPE' },
    ],
    anterior: [
      { ink: 'black', means: 'Scars, foreign bodies, sutures, lacerations' },
      { ink: 'blue', means: 'Oedema, Descemet folds' },
      { ink: 'brown', means: 'Pigment: iris, naevus, pigmented KP, rust ring' },
      { ink: 'red', means: 'Blood and vessels: hyphaema, pannus, injection, subconjunctival haemorrhage' },
      { ink: 'yellow', means: 'Infiltrate, hypopyon, keratic precipitates, pinguecula' },
      { ink: 'green', means: 'Fluorescein staining (epithelial defect, dendrite); lens opacity' },
    ],
  };

  /* ── Chart geometry ───────────────────────────────────────────────────────
   * Both charts are drawn as the examiner faces the patient: 12 is superior,
   * 3 is on the examiner's right. So for the right eye (OD) the nose is at 3
   * and for the left eye (OS) the nose is at 9.
   *
   * Fundus units are fractions of the chart radius R (outer circle = anterior
   * edge of the pars plana = 1). The fovea is the centre. Anterior-segment
   * units are millimetres from the corneal centre. In both, x grows to the
   * right and y grows downward. */
  CH.FUNDUS = {
    VIEWBOX: [0, 0, 440, 440],
    CX: 220, CY: 220, R: 186,
    R_EQ: 0.60,        // inner circle: equator
    R_ORA: 0.82,       // middle circle: ora serrata
    R_PP: 1.0,         // outer circle: anterior limit of pars plana
    DD: 0.07,          // one disc diameter (1.5 mm) on the chart; schematic, not to scale
    MM: 0.07 / 1.5,
    DISC_X: 0.20,      // disc centre, nasal to the fovea (sign flips with the eye)
    DISC_Y: -0.012,
    DISC_RX: 0.036, DISC_RY: 0.043,
    MIN_GLYPH: 0.05,   // smallest drawn lesion, so a quarter-DD hole is still visible
  };

  CH.ANTERIOR = {
    VIEWBOX: [0, 0, 440, 330],
    CX: 220, CY: 165,
    PX_PER_MM: 11,
    R_LIMBUS: 5.75,    // corneal radius, mm
    R_PUPIL: 1.75,     // default pupil radius, mm
    R_MAX: 12.5,       // drawing limit on the bulbar conjunctiva
    MIN_GLYPH: 0.7,    // mm
  };

  /* ── Radial zones ─────────────────────────────────────────────────────────
   * `say` phrases are lower-case and matched as whole words, longest first. */
  CH.zones = {
    fundus: {
      fovea: { at: 'fovea', label: 'at the fovea', say: ['at the fovea', 'in the fovea', 'subfoveal', 'foveal', 'at fovea'] },
      macula: { at: 'fovea', label: 'in the macula', say: ['in the macula', 'at the macula', 'involving the macula', 'macular', 'in the macular area'] },
      disc: { at: 'disc', label: 'at the disc', say: ['at the disc', 'on the disc', 'at the optic disc', 'at the optic nerve', 'around the disc', 'peripapillary', 'juxtapapillary', 'at the disc margin'] },
      posterior_pole: { r: 0.16, label: 'in the posterior pole', say: ['in the posterior pole', 'at the posterior pole', 'posterior pole'] },
      arcades: { r: 0.27, label: 'along the arcade', say: ['along the arcade', 'along the arcades', 'at the arcade', 'at the arcades', 'on the arcade', 'arcade', 'arcades'] },
      mid_periphery: { r: 0.43, label: 'in the mid-periphery', say: ['in the mid periphery', 'in the midperiphery', 'mid periphery', 'midperiphery', 'mid peripheral', 'midperipheral', 'mid peripherally'] },
      post_equator: { r: 0.52, label: 'posterior to the equator', say: ['posterior to the equator', 'just posterior to the equator', 'behind the equator', 'post equatorial', 'postequatorial'] },
      equator: { r: 0.60, label: 'at the equator', say: ['at the equator', 'on the equator', 'equatorial', 'equator'] },
      ant_equator: { r: 0.70, label: 'anterior to the equator', say: ['anterior to the equator', 'just anterior to the equator', 'in front of the equator', 'pre equatorial', 'preequatorial'] },
      periphery: { r: 0.73, label: 'in the periphery', say: ['in the far periphery', 'far periphery', 'far peripheral', 'in the periphery', 'peripherally', 'peripheral'] },
      ora: { r: 0.82, label: 'at the ora', say: ['at the ora serrata', 'near the ora serrata', 'at the ora', 'near the ora', 'ora serrata', 'vitreous base', 'ora'] },
      pars_plana: { r: 0.91, label: 'at the pars plana', say: ['at the pars plana', 'in the pars plana', 'pars plana'] },
    },
    anterior: {
      central: { r: 0, label: 'central', say: ['in the visual axis', 'on the visual axis', 'over the visual axis', 'central cornea', 'centrally', 'central'] },
      paracentral: { r: 2.0, label: 'paracentral', say: ['paracentrally', 'paracentral', 'para central'] },
      midperipheral: { r: 3.3, label: 'mid-peripheral', say: ['mid peripheral', 'midperipheral', 'mid periphery', 'midperiphery'] },
      peripheral: { r: 4.6, label: 'peripheral', say: ['peripheral cornea', 'peripherally', 'peripheral', 'in the periphery'] },
      limbus: { r: 5.75, label: 'at the limbus', say: ['at the limbus', 'on the limbus', 'perilimbal', 'limbal', 'limbus'] },
      conj: { r: 8.2, label: 'on the conjunctiva', say: ['on the bulbar conjunctiva', 'on the conjunctiva', 'bulbar conjunctiva', 'on the sclera', 'conjunctival', 'scleral'] },
      pupil_margin: { r: 'pupil', label: 'at the pupil margin', say: ['at the pupil margin', 'at the pupillary margin', 'pupillary margin', 'pupil margin', 'pupillary border'] },
      iris_periphery: { r: 4.9, label: 'peripheral iris', say: ['peripheral iris', 'iris root', 'at the iris root'] },
    },
  };

  /* ── Quadrants ────────────────────────────────────────────────────────────
   * Resolved per eye by CH.geo.quadrantClock. `half` widens an arc lesion. */
  CH.quadrants = {
    superior: { say: ['superiorly', 'superior'] },
    inferior: { say: ['inferiorly', 'inferior'] },
    nasal: { say: ['nasally', 'nasal'] },
    temporal: { say: ['temporally', 'temporal'] },
    superotemporal: { say: ['superotemporally', 'superotemporal', 'supero temporal', 'superior temporal', 'supratemporal', 'supra temporal'] },
    superonasal: { say: ['superonasally', 'superonasal', 'supero nasal', 'superior nasal', 'supranasal', 'supra nasal'] },
    inferotemporal: { say: ['inferotemporally', 'inferotemporal', 'infero temporal', 'inferior temporal', 'infratemporal', 'infra temporal'] },
    inferonasal: { say: ['inferonasally', 'inferonasal', 'infero nasal', 'inferior nasal', 'infranasal', 'infra nasal'] },
  };

  /* ── Lesion catalogue ─────────────────────────────────────────────────────
   * geom:  point  — one glyph at (clock, radius)
   *        arc    — a band following the circumference, clockFrom → clockTo at one radius
   *        sector — a filled region between two radii across a clock range (detachment, schisis)
   *        global — affects the whole eye; drawn at a conventional place unless a location is given
   *        level  — a fluid level in the anterior chamber, height in mm from 6 o'clock
   * say:     phrases that always mean this lesion
   * sayCtx:  ambiguous phrases that mean this lesion only when the current section is this chart
   * zone/at/clock/size: defaults used when not said (and reported in finding.assumed) */
  const L = (CH.lesions = {});
  const add = (id, def) => { L[id] = Object.assign({ id }, def); };

  // Fundus — breaks
  add('horseshoe_tear', { chart: 'fundus', cat: 'break', label: 'Horseshoe tear', abbr: 'HST', geom: 'point', glyph: 'horseshoe', ink: { fill: 'red', stroke: 'blue' }, zone: 'ant_equator', size: { w: 1, unit: 'DD' }, say: ['horseshoe retinal tear', 'horseshoe tear', 'horse shoe tear', 'flap tear', 'u shaped tear', 'retinal tear', 'hst'], sayCtx: ['tear'] });
  add('operculated_hole', { chart: 'fundus', cat: 'break', label: 'Operculated hole', geom: 'point', glyph: 'operculated', ink: { fill: 'red', stroke: 'blue' }, zone: 'ant_equator', size: { w: 0.5, unit: 'DD' }, say: ['operculated retinal hole', 'operculated hole', 'operculated tear', 'operculated break', 'hole with operculum', 'hole with an operculum'] });
  add('atrophic_hole', { chart: 'fundus', cat: 'break', label: 'Atrophic hole', geom: 'point', glyph: 'hole', ink: { fill: 'red', stroke: 'blue' }, zone: 'ant_equator', size: { w: 0.4, unit: 'DD' }, say: ['atrophic retinal hole', 'atrophic hole', 'round hole', 'retinal hole', 'retinal break'], sayCtx: ['hole', 'break'] });
  add('giant_tear', { chart: 'fundus', cat: 'break', label: 'Giant retinal tear', abbr: 'GRT', geom: 'arc', glyph: 'tear_arc', ink: { fill: 'red', stroke: 'blue' }, zone: 'ant_equator', size: { w: 3, unit: 'ch' }, say: ['giant retinal tear', 'giant tear', 'grt'] });
  add('dialysis', { chart: 'fundus', cat: 'break', label: 'Retinal dialysis', geom: 'arc', glyph: 'tear_arc', ink: { fill: 'red', stroke: 'blue' }, zone: 'ora', size: { w: 1.5, unit: 'ch' }, say: ['retinal dialysis', 'dialysis'] });

  // Fundus — peripheral degenerations
  add('lattice', { chart: 'fundus', cat: 'degeneration', label: 'Lattice degeneration', geom: 'arc', glyph: 'lattice', ink: { stroke: 'blue' }, zone: 'ant_equator', size: { w: 1, unit: 'ch' }, say: ['lattice degeneration', 'lattice'] });
  add('snail_track', { chart: 'fundus', cat: 'degeneration', label: 'Snail-track degeneration', geom: 'arc', glyph: 'snailtrack', ink: { stroke: 'blue' }, zone: 'ant_equator', size: { w: 1, unit: 'ch' }, say: ['snail track degeneration', 'snailtrack degeneration', 'snail track', 'snailtrack'] });
  add('wwop', { chart: 'fundus', cat: 'degeneration', label: 'White without pressure', abbr: 'WWOP', geom: 'arc', glyph: 'outline_band', ink: { stroke: 'blue' }, zone: 'periphery', size: { w: 2, unit: 'ch' }, say: ['white without pressure', 'white with pressure', 'wwop'] });
  add('cobblestone', { chart: 'fundus', cat: 'degeneration', label: 'Cobblestone degeneration', geom: 'arc', glyph: 'cobblestone', ink: { fill: 'yellow', stroke: 'black' }, zone: 'periphery', size: { w: 2, unit: 'ch' }, say: ['cobblestone degeneration', 'paving stone degeneration', 'pavingstone degeneration', 'cobblestone', 'paving stone', 'pavingstone'] });
  add('retinal_tuft', { chart: 'fundus', cat: 'degeneration', label: 'Retinal tuft', geom: 'point', glyph: 'dot', ink: { fill: 'blue' }, zone: 'periphery', size: { w: 0.3, unit: 'DD' }, say: ['cystic retinal tuft', 'retinal tuft', 'cystic tuft', 'tuft'] });
  add('retinoschisis', { chart: 'fundus', cat: 'detachment', label: 'Retinoschisis', geom: 'sector', glyph: 'schisis', ink: { stroke: 'blue' }, zone: 'equator', size: { w: 2, unit: 'ch' }, say: ['retinoschisis', 'retino schisis', 'schisis'] });

  // Fundus — detachment
  add('rd', { chart: 'fundus', cat: 'detachment', label: 'Retinal detachment', abbr: 'RD', geom: 'sector', glyph: 'detachment', ink: { fill: 'blue', stroke: 'blue' }, zone: 'post_equator', size: { w: 3, unit: 'ch' }, say: ['rhegmatogenous retinal detachment', 'rhegmatogenous detachment', 'retinal detachment', 'detached retina', 'rrd'], sayCtx: ['detachment', 'rd', 'detached'] });
  add('trd', { chart: 'fundus', cat: 'detachment', label: 'Tractional detachment', abbr: 'TRD', geom: 'sector', local: true, glyph: 'detachment', ink: { fill: 'blue', stroke: 'blue' }, zone: 'arcades', size: { w: 2, unit: 'ch' }, say: ['tractional retinal detachment', 'tractional detachment', 'traction detachment', 'trd'] });
  add('srf', { chart: 'fundus', cat: 'detachment', label: 'Subretinal fluid', abbr: 'SRF', geom: 'point', glyph: 'blob', ink: { fill: 'blue', stroke: 'blue' }, zone: 'ant_equator', size: { w: 2, unit: 'DD' }, say: ['cuff of subretinal fluid', 'subretinal fluid', 'srf'] });
  add('demarcation_line', { chart: 'fundus', cat: 'scar', label: 'Demarcation line', geom: 'arc', glyph: 'line_arc', ink: { stroke: 'black' }, zone: 'equator', size: { w: 2, unit: 'ch' }, say: ['pigment demarcation line', 'pigmented demarcation line', 'demarcation line', 'high water mark'] });

  // Fundus — haemorrhage, exudate, vascular
  add('dot_blot', { chart: 'fundus', cat: 'hemorrhage', label: 'Dot-blot haemorrhage', abbr: 'DBH', geom: 'point', glyph: 'blots', ink: { fill: 'red' }, zone: 'mid_periphery', size: { w: 1, unit: 'DD' }, say: ['dot and blot hemorrhages', 'dot and blot hemorrhage', 'dot blot hemorrhages', 'dot blot hemorrhage', 'blot hemorrhages', 'blot hemorrhage', 'intraretinal hemorrhages', 'intraretinal hemorrhage', 'retinal hemorrhages', 'retinal hemorrhage', 'dbh'], sayCtx: ['hemorrhages', 'hemorrhage', 'heme'] });
  add('flame', { chart: 'fundus', cat: 'hemorrhage', label: 'Flame haemorrhage', geom: 'point', glyph: 'flame', ink: { fill: 'red' }, zone: 'arcades', size: { w: 1, unit: 'DD' }, say: ['flame shaped hemorrhages', 'flame shaped hemorrhage', 'flame hemorrhages', 'flame hemorrhage', 'splinter hemorrhage', 'disc hemorrhage', 'drance hemorrhage'] });
  add('preretinal_heme', { chart: 'fundus', cat: 'hemorrhage', label: 'Preretinal haemorrhage', geom: 'point', glyph: 'boat', ink: { fill: 'red' }, zone: 'arcades', size: { w: 2, unit: 'DD' }, say: ['preretinal hemorrhage', 'pre retinal hemorrhage', 'subhyaloid hemorrhage', 'sub hyaloid hemorrhage', 'boat shaped hemorrhage'] });
  add('subretinal_heme', { chart: 'fundus', cat: 'hemorrhage', label: 'Subretinal haemorrhage', geom: 'point', glyph: 'blob', ink: { fill: 'red', stroke: 'red' }, zone: 'posterior_pole', size: { w: 2, unit: 'DD' }, say: ['subretinal hemorrhage', 'sub retinal hemorrhage', 'submacular hemorrhage'] });
  add('vitreous_heme', { chart: 'fundus', cat: 'vitreous', label: 'Vitreous haemorrhage', abbr: 'VH', geom: 'global', glyph: 'haze', ink: { fill: 'green' }, clock: 6, zone: 'mid_periphery', size: { w: 4, unit: 'DD' }, say: ['vitreous hemorrhage', 'vitreous heme', 'vit heme', 'vh'] });
  add('microaneurysms', { chart: 'fundus', cat: 'vascular', label: 'Microaneurysms', abbr: 'MA', geom: 'point', glyph: 'dots', ink: { fill: 'red' }, zone: 'posterior_pole', size: { w: 1.5, unit: 'DD' }, say: ['microaneurysms', 'microaneurysm', 'micro aneurysms', 'mas'] });
  add('exudates', { chart: 'fundus', cat: 'exudate', label: 'Hard exudates', geom: 'point', glyph: 'dots', ink: { fill: 'yellow' }, zone: 'posterior_pole', size: { w: 1.5, unit: 'DD' }, say: ['circinate exudates', 'hard exudates', 'hard exudate', 'lipid exudates', 'exudates', 'exudate', 'lipid'] });
  add('cws', { chart: 'fundus', cat: 'exudate', label: 'Cotton-wool spot', abbr: 'CWS', geom: 'point', glyph: 'fluffy', ink: { fill: 'yellow' }, zone: 'arcades', size: { w: 0.6, unit: 'DD' }, say: ['cotton wool spots', 'cotton wool spot', 'cottonwool spots', 'cottonwool spot', 'soft exudates', 'cws'] });
  add('drusen', { chart: 'fundus', cat: 'exudate', label: 'Drusen', geom: 'point', glyph: 'dots', ink: { fill: 'yellow' }, at: 'fovea', size: { w: 2, unit: 'DD' }, say: ['soft drusen', 'hard drusen', 'macular drusen', 'drusen'] });
  add('nvd', { chart: 'fundus', cat: 'vascular', label: 'New vessels at the disc', abbr: 'NVD', geom: 'point', glyph: 'frond', ink: { stroke: 'red' }, at: 'disc', size: { w: 1.2, unit: 'DD' }, say: ['neovascularization of the disc', 'neovascularization at the disc', 'new vessels at the disc', 'new vessels on the disc', 'nvd'] });
  add('nve', { chart: 'fundus', cat: 'vascular', label: 'New vessels elsewhere', abbr: 'NVE', geom: 'point', glyph: 'frond', ink: { stroke: 'red' }, zone: 'arcades', size: { w: 1, unit: 'DD' }, say: ['neovascularization elsewhere', 'new vessels elsewhere', 'retinal neovascularization', 'nve'], sayCtx: ['neovascularization', 'new vessels'] });

  // Fundus — scars, pigment, tumours
  add('laser_scars', { chart: 'fundus', cat: 'scar', label: 'Laser scars', geom: 'arc', glyph: 'laser', ink: { fill: 'black', stroke: 'black' }, zone: 'ant_equator', size: { w: 1, unit: 'ch' }, say: ['laser retinopexy scars', 'laser retinopexy', 'barrier laser', 'laser demarcation', 'laser scars', 'laser scar', 'focal laser scars', 'laser'] });
  add('prp', { chart: 'fundus', cat: 'scar', label: 'Panretinal laser scars', abbr: 'PRP', geom: 'global', glyph: 'prp', ink: { fill: 'black', stroke: 'black' }, say: ['panretinal photocoagulation scars', 'panretinal photocoagulation', 'pan retinal photocoagulation', 'panretinal laser', 'prp scars', 'prp'] });
  add('cryo_scar', { chart: 'fundus', cat: 'scar', label: 'Cryotherapy scar', geom: 'point', glyph: 'stipple', ink: { fill: 'black', stroke: 'black' }, zone: 'ant_equator', size: { w: 1.5, unit: 'DD' }, say: ['cryotherapy scars', 'cryotherapy scar', 'cryo scars', 'cryo scar', 'cryopexy scar', 'cryopexy'] });
  add('cr_scar', { chart: 'fundus', cat: 'scar', label: 'Chorioretinal scar', geom: 'point', glyph: 'scar', ink: { fill: 'black', stroke: 'black' }, zone: 'mid_periphery', size: { w: 1, unit: 'DD' }, say: ['chorioretinal scars', 'chorioretinal scar', 'chorioretinal atrophy', 'cr scar', 'pigmented scar'], sayCtx: ['scar', 'scars'] });
  add('pigment', { chart: 'fundus', cat: 'scar', label: 'Pigment clumping', geom: 'point', glyph: 'stipple', ink: { fill: 'black', stroke: 'black' }, zone: 'mid_periphery', size: { w: 1, unit: 'DD' }, say: ['pigment clumping', 'pigment clumps', 'pigment clump', 'bone spicules', 'bone spicule pigmentation', 'rpe hyperplasia', 'pigmentary changes', 'pigmentation'] });
  add('chrpe', { chart: 'fundus', cat: 'tumour', label: 'CHRPE', geom: 'point', glyph: 'solid', ink: { fill: 'black', stroke: 'black' }, zone: 'mid_periphery', size: { w: 1.5, unit: 'DD' }, say: ['congenital hypertrophy of the retinal pigment epithelium', 'congenital hypertrophy of the rpe', 'bear tracks', 'chrpe'] });
  add('nevus', { chart: 'fundus', cat: 'tumour', label: 'Choroidal naevus', geom: 'point', glyph: 'solid', ink: { fill: 'brown', stroke: 'brown' }, zone: 'mid_periphery', size: { w: 1.5, unit: 'DD' }, say: ['choroidal nevus', 'choroidal naevus'], sayCtx: ['nevus', 'naevus'] });
  add('melanoma', { chart: 'fundus', cat: 'tumour', label: 'Choroidal mass', geom: 'point', glyph: 'mass', ink: { fill: 'brown', stroke: 'brown' }, zone: 'mid_periphery', size: { w: 4, unit: 'DD' }, say: ['choroidal melanoma', 'choroidal mass', 'choroidal tumor', 'choroidal tumour', 'pigmented choroidal lesion'], sayCtx: ['melanoma', 'mass', 'tumor', 'tumour'] });

  // Fundus — macula and vitreous
  add('erm', { chart: 'fundus', cat: 'macular', label: 'Epiretinal membrane', abbr: 'ERM', geom: 'point', glyph: 'wrinkle', ink: { stroke: 'green' }, at: 'fovea', size: { w: 2, unit: 'DD' }, say: ['epiretinal membrane', 'epi retinal membrane', 'macular pucker', 'cellophane maculopathy', 'erm'] });
  add('macular_hole', { chart: 'fundus', cat: 'macular', label: 'Macular hole', geom: 'point', glyph: 'hole', ink: { fill: 'red', stroke: 'blue' }, at: 'fovea', size: { w: 0.4, unit: 'DD' }, say: ['full thickness macular hole', 'lamellar macular hole', 'macular hole', 'lamellar hole', 'ftmh'] });
  add('macular_edema', { chart: 'fundus', cat: 'macular', label: 'Macular oedema', geom: 'point', glyph: 'ring_fill', ink: { fill: 'yellow', stroke: 'blue' }, at: 'fovea', size: { w: 2, unit: 'DD' }, say: ['clinically significant macular edema', 'diabetic macular edema', 'cystoid macular edema', 'macular edema', 'macular thickening', 'csme', 'dme', 'cme'] });
  add('cnv', { chart: 'fundus', cat: 'macular', label: 'Choroidal neovascularisation', abbr: 'CNV', geom: 'point', glyph: 'blob', ink: { fill: 'green', stroke: 'red' }, at: 'fovea', size: { w: 1.5, unit: 'DD' }, say: ['choroidal neovascular membrane', 'choroidal neovascularization', 'subretinal neovascular membrane', 'cnvm', 'cnv'] });
  add('ga', { chart: 'fundus', cat: 'macular', label: 'Geographic atrophy', abbr: 'GA', geom: 'point', glyph: 'scar', ink: { fill: 'yellow', stroke: 'black' }, at: 'fovea', size: { w: 2, unit: 'DD' }, say: ['geographic atrophy', 'rpe atrophy', 'macular atrophy', 'ga'] });
  add('pvd', { chart: 'fundus', cat: 'vitreous', label: 'Posterior vitreous detachment', abbr: 'PVD', geom: 'global', glyph: 'weiss', ink: { stroke: 'green' }, at: 'disc', say: ['posterior vitreous detachment', 'weiss ring', 'pvd'] });
  add('vitreous_pigment', { chart: 'fundus', cat: 'vitreous', label: 'Pigment in the vitreous', geom: 'global', glyph: 'haze_dots', ink: { fill: 'green' }, clock: 12, zone: 'post_equator', size: { w: 2, unit: 'DD' }, say: ['pigment cells in the vitreous', 'pigment in the vitreous', 'pigmented cells in the vitreous', 'tobacco dust', 'shafer sign', 'shaffer sign', 'schaffer sign'] });
  add('asteroid', { chart: 'fundus', cat: 'vitreous', label: 'Asteroid hyalosis', geom: 'global', glyph: 'haze_dots', ink: { fill: 'green' }, clock: 6, zone: 'posterior_pole', size: { w: 5, unit: 'DD' }, say: ['asteroid hyalosis', 'asteroid bodies'] });
  add('floaters', { chart: 'fundus', cat: 'vitreous', label: 'Vitreous opacities', geom: 'global', glyph: 'haze_dots', ink: { fill: 'green' }, clock: 6, zone: 'arcades', size: { w: 3, unit: 'DD' }, say: ['vitreous opacities', 'vitreous opacity', 'vitreous floaters', 'vitreous debris', 'vitreous cells', 'vitreous cell', 'floaters'] });

  // Fundus — surgical
  add('buckle', { chart: 'fundus', cat: 'surgical', label: 'Scleral buckle', geom: 'arc', glyph: 'buckle', ink: { stroke: 'black' }, zone: 'ant_equator', size: { w: 12, unit: 'ch' }, say: ['encircling scleral buckle', 'scleral buckle', 'encircling band', 'encircling buckle', 'segmental buckle', 'buckle indent', 'buckle'] });

  add('gas', { chart: 'fundus', cat: 'surgical', label: 'Gas bubble', geom: 'global', glyph: 'gas', ink: { stroke: 'blue' }, percent: 50, say: ['gas bubble', 'gas tamponade', 'gas fill', 'sf6', 'c3f8'], sayCtx: ['gas', 'bubble'] });
  add('oil', { chart: 'fundus', cat: 'surgical', label: 'Silicone oil', geom: 'global', glyph: 'oil', ink: { stroke: 'blue' }, say: ['silicone oil tamponade', 'silicone oil', 'oil tamponade', 'oil in situ', 'oil fill', 'under oil'] });

  // Anterior — cornea
  add('epi_defect', { chart: 'anterior', cat: 'cornea', label: 'Epithelial defect', geom: 'point', glyph: 'blob', ink: { fill: 'green', stroke: 'green' }, zone: 'central', size: { w: 2, unit: 'mm' }, say: ['corneal epithelial defect', 'epithelial defect', 'epi defect', 'corneal abrasion', 'abrasion', 'area of staining', 'fluorescein staining'] });
  add('pee', { chart: 'anterior', cat: 'cornea', label: 'Punctate epithelial erosions', abbr: 'PEE', geom: 'point', glyph: 'dots', ink: { fill: 'green' }, clock: 6, zone: 'midperipheral', size: { w: 4, unit: 'mm' }, say: ['punctate epithelial erosions', 'superficial punctate keratitis', 'punctate staining', 'punctate erosions', 'pee', 'spk'] });
  add('dendrite', { chart: 'anterior', cat: 'cornea', label: 'Dendrite', geom: 'point', glyph: 'dendrite', ink: { stroke: 'green' }, zone: 'central', size: { w: 3, unit: 'mm' }, say: ['dendritic ulcer', 'dendritic lesion', 'dendrite'] });
  add('infiltrate', { chart: 'anterior', cat: 'cornea', label: 'Corneal infiltrate', geom: 'point', glyph: 'blob', ink: { fill: 'yellow', stroke: 'orange' }, zone: 'paracentral', size: { w: 1.5, unit: 'mm' }, say: ['corneal infiltrate', 'stromal infiltrate', 'infiltrate'] });
  add('ulcer', { chart: 'anterior', cat: 'cornea', label: 'Corneal ulcer', geom: 'point', glyph: 'ulcer', ink: { fill: 'yellow', stroke: 'green' }, zone: 'paracentral', size: { w: 2, unit: 'mm' }, say: ['corneal ulcer', 'ulcer'] });
  add('corneal_scar', { chart: 'anterior', cat: 'cornea', label: 'Corneal scar', geom: 'point', glyph: 'scar', ink: { fill: 'black', stroke: 'black' }, zone: 'paracentral', size: { w: 2, unit: 'mm' }, say: ['corneal scar', 'stromal scar', 'corneal opacity', 'leukoma', 'leucoma'], sayCtx: ['scar', 'opacity'] });
  add('corneal_edema', { chart: 'anterior', cat: 'cornea', label: 'Corneal oedema', geom: 'point', glyph: 'haze', ink: { fill: 'blue' }, zone: 'central', size: { w: 6, unit: 'mm' }, say: ['corneal edema', 'stromal edema', 'epithelial edema', 'microcystic edema'], sayCtx: ['edema'] });
  add('folds', { chart: 'anterior', cat: 'cornea', label: 'Descemet folds', geom: 'point', glyph: 'folds', ink: { stroke: 'blue' }, zone: 'central', size: { w: 5, unit: 'mm' }, say: ['descemet folds', 'descemet membrane folds', 'descemets folds', 'striae', 'folds'] });
  add('corneal_nv', { chart: 'anterior', cat: 'cornea', label: 'Corneal neovascularisation', geom: 'arc', glyph: 'vessels_in', ink: { stroke: 'red' }, zone: 'limbus', size: { w: 2, h: 1.5, unit: 'ch' }, say: ['corneal neovascularization', 'corneal vascularization', 'ghost vessels', 'pannus'], sayCtx: ['neovascularization', 'new vessels'] });
  add('foreign_body', { chart: 'anterior', cat: 'cornea', label: 'Foreign body', abbr: 'FB', geom: 'point', glyph: 'solid', ink: { fill: 'black', stroke: 'black' }, zone: 'paracentral', size: { w: 0.7, unit: 'mm' }, say: ['metallic foreign body', 'corneal foreign body', 'foreign body', 'fb'] });
  add('rust_ring', { chart: 'anterior', cat: 'cornea', label: 'Rust ring', geom: 'point', glyph: 'ring', ink: { stroke: 'brown' }, zone: 'paracentral', size: { w: 1, unit: 'mm' }, say: ['rust ring'] });
  add('laceration', { chart: 'anterior', cat: 'cornea', label: 'Laceration', geom: 'point', glyph: 'line', ink: { stroke: 'black' }, zone: 'paracentral', size: { w: 3, unit: 'mm' }, say: ['full thickness laceration', 'corneal laceration', 'scleral laceration', 'laceration', 'corneal wound'] });
  add('sutures', { chart: 'anterior', cat: 'surgical', label: 'Sutures', geom: 'arc', glyph: 'sutures', ink: { stroke: 'black' }, zone: 'peripheral', size: { w: 1, unit: 'ch' }, say: ['interrupted sutures', 'running suture', 'corneal sutures', 'sutures', 'suture'] });
  add('graft', { chart: 'anterior', cat: 'surgical', label: 'Corneal graft', geom: 'global', glyph: 'graft', ink: { stroke: 'black' }, say: ['penetrating keratoplasty', 'corneal graft', 'corneal transplant', 'pk graft', 'dsaek', 'dmek', 'dalk'] });
  add('guttae', { chart: 'anterior', cat: 'cornea', label: 'Guttae', geom: 'point', glyph: 'dots', ink: { fill: 'brown' }, zone: 'central', size: { w: 4, unit: 'mm' }, say: ['corneal guttae', 'corneal guttata', 'guttae', 'guttata'] });
  add('kp', { chart: 'anterior', cat: 'cornea', label: 'Keratic precipitates', abbr: 'KP', geom: 'point', glyph: 'dots', ink: { fill: 'orange' }, clock: 6, zone: 'paracentral', size: { w: 3.5, unit: 'mm' }, say: ['mutton fat keratic precipitates', 'keratic precipitates', 'mutton fat kps', 'fine kps', 'kps', 'kp'] });
  add('arcus', { chart: 'anterior', cat: 'cornea', label: 'Arcus', geom: 'arc', glyph: 'outline_band', ink: { stroke: 'black' }, zone: 'peripheral', size: { w: 12, unit: 'ch' }, say: ['arcus senilis', 'corneal arcus', 'arcus'] });
  add('band_k', { chart: 'anterior', cat: 'cornea', label: 'Band keratopathy', geom: 'global', glyph: 'band', ink: { fill: 'black' }, say: ['band keratopathy'] });

  // Anterior — conjunctiva and sclera
  add('pterygium', { chart: 'anterior', cat: 'conj', label: 'Pterygium', geom: 'point', glyph: 'pterygium', ink: { fill: 'red', stroke: 'red' }, clock: 'nasal', zone: 'limbus', size: { w: 2, unit: 'mm' }, say: ['pterygium'] });
  add('pinguecula', { chart: 'anterior', cat: 'conj', label: 'Pinguecula', geom: 'point', glyph: 'blob', ink: { fill: 'yellow', stroke: 'yellow' }, clock: 'nasal', zone: 'conj', r: 7.2, size: { w: 2, unit: 'mm' }, say: ['pinguecula', 'pinguec'] });
  add('sch', { chart: 'anterior', cat: 'conj', label: 'Subconjunctival haemorrhage', abbr: 'SCH', geom: 'arc', glyph: 'patch', ink: { fill: 'red' }, zone: 'conj', r: 8.0, size: { w: 3, h: 4, unit: 'ch' }, say: ['subconjunctival hemorrhage', 'sub conjunctival hemorrhage', 'subconj hemorrhage', 'subconj heme', 'sch'], sayCtx: ['hemorrhage', 'heme'] });
  add('injection', { chart: 'anterior', cat: 'conj', label: 'Conjunctival injection', geom: 'arc', glyph: 'vessels_out', ink: { stroke: 'red' }, zone: 'conj', r: 7.4, size: { w: 12, h: 3, unit: 'ch' }, say: ['conjunctival injection', 'conjunctival hyperemia', 'ciliary flush', 'ciliary injection', 'scleral injection', 'hyperemia'], sayCtx: ['injected'] });
  add('conj_nevus', { chart: 'anterior', cat: 'conj', label: 'Conjunctival naevus', geom: 'point', glyph: 'solid', ink: { fill: 'brown', stroke: 'brown' }, zone: 'conj', size: { w: 2, unit: 'mm' }, say: ['conjunctival nevus', 'conjunctival naevus', 'conjunctival pigmented lesion'], sayCtx: ['nevus', 'naevus'] });
  add('conj_cyst', { chart: 'anterior', cat: 'conj', label: 'Conjunctival cyst', geom: 'point', glyph: 'ring', ink: { stroke: 'blue' }, zone: 'conj', size: { w: 2, unit: 'mm' }, say: ['conjunctival cyst', 'inclusion cyst'] });
  add('bleb', { chart: 'anterior', cat: 'surgical', label: 'Filtering bleb', geom: 'point', glyph: 'bleb', ink: { stroke: 'blue' }, clock: 12, zone: 'conj', r: 7.6, size: { w: 4, unit: 'mm' }, say: ['filtering bleb', 'trabeculectomy bleb', 'bleb'] });
  add('tube', { chart: 'anterior', cat: 'surgical', label: 'Tube shunt', geom: 'point', glyph: 'tube', ink: { stroke: 'black' }, clock: 'superotemporal', zone: 'limbus', size: { w: 3, unit: 'mm' }, say: ['glaucoma drainage device', 'tube shunt', 'ahmed valve', 'baerveldt', 'tube'] });

  // Anterior — chamber, iris, lens
  add('hyphema', { chart: 'anterior', cat: 'ac', label: 'Hyphaema', geom: 'level', glyph: 'level', ink: { fill: 'red' }, size: { w: 1, unit: 'mm' }, say: ['hyphema', 'hyphaema', 'layered blood'] });
  add('hypopyon', { chart: 'anterior', cat: 'ac', label: 'Hypopyon', geom: 'level', glyph: 'level', ink: { fill: 'yellow' }, size: { w: 1, unit: 'mm' }, say: ['hypopyon'] });
  add('pi', { chart: 'anterior', cat: 'iris', label: 'Peripheral iridotomy', abbr: 'PI', geom: 'point', glyph: 'ring', ink: { stroke: 'black' }, clock: 12, zone: 'iris_periphery', size: { w: 0.6, unit: 'mm' }, say: ['laser peripheral iridotomy', 'peripheral iridotomy', 'peripheral iridectomy', 'patent iridotomy', 'iridotomy', 'iridectomy', 'lpi', 'pi'] });
  add('synechiae', { chart: 'anterior', cat: 'iris', label: 'Posterior synechiae', abbr: 'PS', geom: 'arc', glyph: 'synechiae', ink: { stroke: 'brown' }, zone: 'pupil_margin', size: { w: 2, unit: 'ch' }, say: ['posterior synechiae', 'posterior synechia', 'synechiae', 'synechia'] });
  add('rubeosis', { chart: 'anterior', cat: 'iris', label: 'Iris neovascularisation', abbr: 'NVI', geom: 'arc', glyph: 'vessels_pupil', ink: { stroke: 'red' }, zone: 'pupil_margin', size: { w: 12, unit: 'ch' }, say: ['neovascularization of the iris', 'iris neovascularization', 'rubeosis iridis', 'rubeosis', 'nvi'] });
  add('iris_nevus', { chart: 'anterior', cat: 'iris', label: 'Iris naevus', geom: 'point', glyph: 'solid', ink: { fill: 'brown', stroke: 'brown' }, zone: 'midperipheral', size: { w: 1.5, unit: 'mm' }, say: ['iris nevus', 'iris naevus', 'iris freckle', 'pigmented iris lesion'] });
  add('tid', { chart: 'anterior', cat: 'iris', label: 'Transillumination defects', geom: 'arc', glyph: 'ticks', ink: { stroke: 'red' }, zone: 'midperipheral', size: { w: 12, unit: 'ch' }, say: ['transillumination defects', 'transillumination defect', 'iris transillumination'] });
  add('iol', { chart: 'anterior', cat: 'lens', label: 'Intraocular lens', abbr: 'IOL', geom: 'global', glyph: 'iol', ink: { stroke: 'black' }, say: ['posterior chamber intraocular lens', 'posterior chamber iol', 'intraocular lens', 'iol in the bag', 'pseudophakia', 'pseudophakic', 'pciol', 'pc iol', 'iol'] });
  add('pco', { chart: 'anterior', cat: 'lens', label: 'Posterior capsular opacification', abbr: 'PCO', geom: 'global', glyph: 'pco', ink: { fill: 'green' }, say: ['posterior capsular opacification', 'posterior capsule opacification', 'capsular opacification', 'pco'] });
  add('cataract', { chart: 'anterior', cat: 'lens', label: 'Cataract', geom: 'global', glyph: 'cataract', ink: { fill: 'green' }, say: ['mature cataract', 'white cataract', 'dense cataract', 'cataract'] });

  /* Lesions whose radial position is fixed by anatomy. A default zone for these is not a guess,
   * so it is never reported in finding.assumed. */
  ['injection', 'sch', 'pi', 'synechiae', 'rubeosis', 'tid', 'arcus', 'corneal_nv', 'pterygium', 'pinguecula', 'tube', 'bleb',
    'dialysis', 'buckle', 'cobblestone', 'wwop'].forEach(k => { if (L[k]) L[k].fixedZone = true; });

  /* ── Field catalogue ──────────────────────────────────────────────────────
   * scope 'eye' fields live at record.eyes[eye].<path>; scope 'patient' fields
   * at record.<path>. All values are stored as display-ready strings.
   * type: va | near | iop | mm | grade | cdr | rx | yesno | text | number | drug | interval
 *   drug     — one of the canonical names in `values` (keys), matched by any of its spoken forms
 *   interval — a duration such as "8 weeks", stored as said ("8 weeks")
   * section tells the parser which chart context a field implies (if any). */
  const F = (CH.fields = {});
  const field = (path, def) => { F[path] = Object.assign({ path }, def); };

  field('va.sc', { scope: 'eye', type: 'va', label: 'VA sc', section: 'exam', say: ['uncorrected visual acuity', 'uncorrected vision', 'visual acuity without correction', 'vision without correction', 'unaided vision', 'visual acuity', 'vision', 'acuity', 'va sc', 'va'] });
  field('va.cc', { scope: 'eye', type: 'va', label: 'VA cc', section: 'exam', say: ['best corrected visual acuity', 'best corrected vision', 'corrected visual acuity', 'corrected vision', 'visual acuity with correction', 'vision with correction', 'vision with glasses', 'with correction', 'with glasses', 'best corrected', 'bcva', 'va cc'] });
  field('va.ph', { scope: 'eye', type: 'va', label: 'Pinhole', section: 'exam', say: ['pinhole vision', 'pinhole acuity', 'pinholes to', 'pinholing to', 'pinhole', 'ph'] });
  field('va.near', { scope: 'eye', type: 'near', label: 'Near', section: 'exam', say: ['near visual acuity', 'near vision', 'near acuity'] });
  field('iop.value', { scope: 'eye', type: 'iop', label: 'IOP', section: 'exam', say: ['intraocular pressures', 'intraocular pressure', 'eye pressures', 'eye pressure', 'pressures', 'pressure', 'tensions', 'tension', 'tonometry', 'applanation', 'iop'] });
  field('iop.method', { scope: 'eye', type: 'text', label: 'Tonometry method', section: 'exam', say: [], values: { Goldmann: ['goldmann', 'goldman', 'applanation'], 'Tono-Pen': ['tono pen', 'tonopen'], iCare: ['icare', 'i care', 'rebound'], NCT: ['non contact', 'noncontact', 'air puff', 'nct'], Perkins: ['perkins'] } });
  field('iop.time', { scope: 'eye', type: 'text', label: 'Time', section: 'exam', say: [] });
  field('pupil.size', { scope: 'eye', type: 'mm', label: 'Pupil size', section: 'exam', say: ['pupil size', 'pupil diameter'] });
  field('pupil.reaction', { scope: 'eye', type: 'text', label: 'Pupils', section: 'exam', say: ['pupillary reaction', 'pupil reaction', 'pupils', 'pupil'] });
  field('pupil.rapd', { scope: 'eye', type: 'text', label: 'RAPD', section: 'exam', say: ['relative afferent pupillary defect', 'afferent pupillary defect', 'marcus gunn pupil', 'marcus gunn', 'rapd', 'apd'] });
  field('motility', { scope: 'eye', type: 'text', label: 'Motility', section: 'exam', say: ['extraocular movements', 'extraocular motility', 'ocular motility', 'motility', 'eoms', 'eom'] });
  field('cvf', { scope: 'eye', type: 'text', label: 'Confrontation fields', section: 'exam', say: ['confrontation visual fields', 'confrontation fields', 'visual fields', 'confrontation', 'cvf'] });
  field('rx.auto', { scope: 'eye', type: 'rx', label: 'Autorefraction', section: 'exam', say: ['autorefraction', 'auto refraction', 'autorefractor', 'auto refractor', 'autoref', 'auto ref'] });
  field('rx.manifest', { scope: 'eye', type: 'rx', label: 'Manifest refraction', section: 'exam', say: ['manifest refraction', 'subjective refraction', 'manifest', 'refraction', 'mrx'] });
  field('rx.present', { scope: 'eye', type: 'rx', label: 'Present glasses', section: 'exam', say: ['present glasses', 'current glasses', 'present prescription', 'current prescription', 'present rx', 'current rx', 'lensometry', 'lensometer', 'wearing'] });
  field('sle.lids', { scope: 'eye', type: 'text', label: 'Lids and lashes', section: 'anterior', say: ['lids and lashes', 'lids and margins', 'lid margins', 'eyelids', 'lids', 'lashes'] });
  field('sle.conj', { scope: 'eye', type: 'text', label: 'Conjunctiva / sclera', section: 'anterior', say: ['conjunctiva and sclera', 'conj and sclera', 'conjunctiva', 'sclera', 'conj'] });
  field('sle.cornea', { scope: 'eye', type: 'text', label: 'Cornea', section: 'anterior', say: ['cornea'] });
  field('sle.ac', { scope: 'eye', type: 'text', label: 'Anterior chamber', section: 'anterior', say: ['anterior chamber', 'chamber', 'ac'] });
  field('sle.cells', { scope: 'eye', type: 'grade', label: 'AC cells', section: 'anterior', say: ['anterior chamber cells', 'anterior chamber cell', 'ac cells', 'ac cell', 'cells', 'cell'] });
  field('sle.flare', { scope: 'eye', type: 'grade', label: 'Flare', section: 'anterior', say: ['anterior chamber flare', 'ac flare', 'flare'] });
  field('sle.iris', { scope: 'eye', type: 'text', label: 'Iris', section: 'anterior', say: ['iris'] });
  field('sle.lens', { scope: 'eye', type: 'text', label: 'Lens', section: 'anterior', say: ['lens'] });
  field('sle.ns', { scope: 'eye', type: 'grade', label: 'Nuclear sclerosis', section: 'anterior', say: ['nuclear sclerotic cataract', 'nuclear sclerosis', 'nuclear sclerotic', 'nuclear cataract', 'ns'] });
  field('sle.cortical', { scope: 'eye', type: 'grade', label: 'Cortical', section: 'anterior', say: ['cortical cataract', 'cortical spoking', 'cortical changes', 'cortical'] });
  field('sle.psc', { scope: 'eye', type: 'grade', label: 'PSC', section: 'anterior', say: ['posterior subcapsular cataract', 'posterior subcapsular', 'psc'] });
  field('angle.vanHerick', { scope: 'eye', type: 'grade', label: 'Angle (Van Herick)', section: 'anterior', say: ['van herick', 'vanherick', 'van herrick', 'angles', 'angle'] });
  field('fundus.vitreous', { scope: 'eye', type: 'text', label: 'Vitreous', section: 'fundus', say: ['vitreous'] });
  field('fundus.disc', { scope: 'eye', type: 'text', label: 'Disc', section: 'fundus', say: ['optic nerve head', 'optic disc', 'optic nerve', 'disc', 'nerve'] });
  field('fundus.cdr', { scope: 'eye', type: 'cdr', label: 'C/D', section: 'fundus', say: ['cup to disc ratio', 'cup disc ratio', 'cup to disc', 'cup disc', 'c d ratio', 'cd ratio', 'c to d', 'cupping', 'cdr'] });
  field('fundus.macula', { scope: 'eye', type: 'text', label: 'Macula', section: 'fundus', say: ['foveal reflex', 'macula', 'fovea'] });
  field('fundus.vessels', { scope: 'eye', type: 'text', label: 'Vessels', section: 'fundus', say: ['retinal vessels', 'vasculature', 'vessels'] });
  field('fundus.pvr', { scope: 'eye', type: 'text', label: 'PVR', section: 'fundus', say: ['proliferative vitreoretinopathy', 'pvr'] });
  field('fundus.periphery', { scope: 'eye', type: 'text', label: 'Periphery', section: 'fundus', say: ['peripheral retina', 'retinal periphery', 'periphery'] });

  // Intravitreal injections and OCT (per eye)
  field('inj.drug', { scope: 'eye', type: 'drug', label: 'Injection', section: 'fundus', say: ['intravitreal injection of', 'intravitreal injection', 'injection of', 'injected with', 'intravitreal', 'injected'], values: {
    'Eylea HD (aflibercept 8 mg)': ['eylea hd', 'high dose eylea', 'high dose aflibercept', 'aflibercept 8 mg', 'aflibercept 8'],
    'Eylea (aflibercept 2 mg)': ['eylea', 'aflibercept', 'eye lea', 'i lea', 'ilia'],
    'Vabysmo (faricimab)': ['vabysmo', 'faricimab', 'vabismo', 'vabizmo'],
    'Lucentis (ranibizumab)': ['lucentis', 'ranibizumab', 'byooviz', 'ranopto'],
    'Avastin (bevacizumab)': ['avastin', 'bevacizumab'],
    'Beovu (brolucizumab)': ['beovu', 'brolucizumab'],
    'Ozurdex (dexamethasone implant)': ['ozurdex', 'dexamethasone implant'],
    'Triamcinolone': ['triamcinolone', 'kenalog', 'triesence'],
  } });
  field('inj.number', { scope: 'eye', type: 'number', label: 'Injection #', section: 'fundus', say: ['injection number', 'injection no', 'injection #'] });
  field('inj.interval', { scope: 'eye', type: 'interval', label: 'Interval', section: 'fundus', say: ['treat and extend to', 'extending to', 'extend to', 'extended to', 'maintain at', 'maintaining at', 'shorten to', 'shortened to', 'interval of', 'interval'] });
  field('inj.site', { scope: 'eye', type: 'text', label: 'Injection site', section: 'fundus', say: ['injection site', 'injected at', 'site'] });
  field('inj.note', { scope: 'eye', type: 'text', label: 'Injection notes', section: 'fundus', mode: 'append', say: ['injection note', 'injection notes', 'lot number', 'post injection'] });
  field('oct.findings', { scope: 'eye', type: 'text', label: 'OCT', section: 'fundus', say: ['optical coherence tomography', 'oct shows', 'oct showing', 'oct looks', 'oct is', 'oct', 'o c t'] });
  field('oct.cst', { scope: 'eye', type: 'number', label: 'CST (µm)', section: 'fundus', say: ['central subfield thickness', 'central macular thickness', 'central retinal thickness', 'central thickness', 'cst', 'cmt', 'crt'] });

  field('history.cc', { scope: 'patient', type: 'text', label: 'Reason for visit', section: 'history', say: ['chief complaint', 'presenting complaint', 'reason for visit', 'presenting with', 'presents with', 'referred for', 'here for'] });
  field('history.hpi', { scope: 'patient', type: 'text', label: 'History', section: 'history', mode: 'append', say: ['history of present illness', 'history of presenting illness', 'hpi'] });
  field('history.ocular', { scope: 'patient', type: 'text', label: 'Ocular history', section: 'history', mode: 'append', say: ['past ocular history', 'ocular history', 'eye history', 'previous eye surgery', 'past eye history'] });
  field('history.meds', { scope: 'patient', type: 'text', label: 'Medications', section: 'history', say: ['medications', 'medication', 'meds'] });
  field('history.allergies', { scope: 'patient', type: 'text', label: 'Allergies', section: 'history', say: ['allergies', 'allergic to', 'allergy'] });
  field('history.family', { scope: 'patient', type: 'text', label: 'Family history', section: 'history', say: ['family history'] });
  field('history.systemic.dm', { scope: 'patient', type: 'yesno', label: 'Diabetes', section: 'history', say: ['diabetes mellitus', 'type 2 diabetes', 'type 1 diabetes', 'diabetes', 'diabetic', 'dm'] });
  field('history.systemic.htn', { scope: 'patient', type: 'yesno', label: 'Hypertension', section: 'history', say: ['high blood pressure', 'hypertension', 'hypertensive', 'htn'] });
  field('history.systemic.cardiac', { scope: 'patient', type: 'yesno', label: 'Heart disease', section: 'history', say: ['cardiac disease', 'heart disease', 'cardiac history', 'heart problems'] });
  field('history.systemic.thyroid', { scope: 'patient', type: 'yesno', label: 'Thyroid disease', section: 'history', say: ['thyroid disease', 'thyroid problems', 'thyroid'] });
  field('history.systemic.autoimmune', { scope: 'patient', type: 'yesno', label: 'Autoimmune disease', section: 'history', say: ['autoimmune disease', 'autoimmune', 'rheumatoid arthritis', 'arthritis'] });
  field('history.systemic.anticoag', { scope: 'patient', type: 'yesno', label: 'Blood thinners', section: 'history', say: ['blood thinners', 'blood thinner', 'anticoagulants', 'anticoagulation', 'anticoagulated'] });
  field('history.systemic.other', { scope: 'patient', type: 'text', label: 'Other conditions', section: 'history', say: ['other medical conditions', 'other conditions', 'systemic conditions', 'medical history', 'past medical history'] });
  field('history.familyHx.glaucoma', { scope: 'patient', type: 'yesno', label: 'Family: glaucoma', section: 'history', say: ['family history of glaucoma', 'glaucoma in the family'] });
  field('history.familyHx.rd', { scope: 'patient', type: 'yesno', label: 'Family: retinal detachment', section: 'history', say: ['family history of retinal detachment', 'family history of detachment'] });
  field('history.familyHx.amd', { scope: 'patient', type: 'yesno', label: 'Family: macular degeneration', section: 'history', say: ['family history of macular degeneration', 'family history of amd'] });
  field('history.familyHx.blindness', { scope: 'patient', type: 'yesno', label: 'Family: blindness', section: 'history', say: ['family history of blindness'] });
  field('visit.dilation', { scope: 'patient', type: 'text', label: 'Dilation', section: 'exam', say: ['dilated with', 'dilation with', 'dilating drops', 'dilation', 'dilated', 'mydriatic'] });
  field('visit.procedure', { scope: 'patient', type: 'text', label: 'Procedure today', section: 'fundus', mode: 'append', say: ['procedure performed', 'procedure note', 'procedure today', 'procedure'] });
  field('visit.method', { scope: 'patient', type: 'text', label: 'Fundus examined with', section: 'fundus', say: ['fundus examined with', 'examined with', 'examination with', 'viewed with'] });
  field('assessment', { scope: 'patient', type: 'text', label: 'Assessment', mode: 'append', say: ['assessment', 'impression', 'diagnosis', 'diagnoses'] });
  field('plan', { scope: 'patient', type: 'text', label: 'Plan', mode: 'append', say: ['plan', 'recommendation', 'recommendations'] });
  field('followUp', { scope: 'patient', type: 'text', label: 'Follow-up', say: ['follow up in', 'follow up', 'followup in', 'followup', 'return to clinic in', 'return to clinic', 'return in', 'recheck in', 'review in', 'see you in', 'see you back in', 'rtc'] });

  /* How a text field captures speech.
   *   verbatim  — everything up to the next field key / section word / command / end of utterance
   *               is stored as said. Lesion words inside it never create drawings
   *               ("Assessment: retinal tear right eye" must not draw a second tear).
   *   structure — (default for text fields) words up to the next anchor are stored, but a
   *               non-negated lesion phrase inside still becomes a drawn finding
   *               ("cornea: epithelial defect centrally").
   * sticky fields keep capturing across pauses: later utterances are appended until one
   * starts with an eye word, section word, field key or command. */
  ['history.cc', 'history.hpi', 'history.ocular', 'history.meds', 'history.allergies', 'history.family',
    'history.systemic.other', 'assessment', 'plan', 'followUp', 'oct.findings', 'inj.note', 'inj.site',
    'visit.dilation', 'visit.method', 'visit.procedure'].forEach(k => { F[k].capture = 'verbatim'; });
  ['assessment', 'plan', 'history.hpi', 'history.ocular'].forEach(k => { F[k].sticky = true; });

  /* Where a NEGATED lesion phrase is written ("no holes or tears" → fundus.periphery). */
  CH.catHome = {
    break: 'fundus.periphery', degeneration: 'fundus.periphery', detachment: 'fundus.periphery',
    hemorrhage: 'fundus.vessels', exudate: 'fundus.macula', vascular: 'fundus.vessels', scar: 'fundus.periphery',
    tumour: 'fundus.periphery', macular: 'fundus.macula', vitreous: 'fundus.vitreous', surgical: 'fundus.periphery',
    cornea: 'sle.cornea', conj: 'sle.conj', ac: 'sle.ac', iris: 'sle.iris', lens: 'sle.lens',
  };

  /* ── Context words ──────────────────────────────────────────────────────── */
  CH.eyeWords = {
    OD: ['right eye', 'the right', 'right', 'o d', 'od', 'oculus dexter'],
    OS: ['left eye', 'the left', 'left', 'o s', 'os', 'oculus sinister'],
    OU: ['both eyes', 'each eye', 'bilaterally', 'bilateral', 'both', 'o u', 'ou'],
  };
  CH.sectionWords = {
    fundus: ['posterior segment', 'fundus exam', 'fundus examination', 'dilated fundus exam', 'fundus', 'retina', 'dfe'],
    anterior: ['anterior segment', 'slit lamp exam', 'slit lamp examination', 'slit lamp', 'front of the eye', 'sle'],
    exam: ['examination', 'exam'],
    history: ['history', 'background'],
  };

  /* ── Spoken commands ────────────────────────────────────────────────────── */
  CH.commands = {
    undo: { label: 'Undo', say: ['scratch that', 'undo that', 'undo', 'strike that', 'cancel that', 'remove that', 'delete that', 'delete last', 'remove last'] },
    redo: { label: 'Redo', say: ['redo that', 'redo', 'put it back'] },
    clear_drawing: { label: 'Clear the drawing for this eye', say: ['clear the drawing', 'clear drawing', 'clear the chart', 'erase the drawing'] },
    pause: { label: 'Stop listening', say: ['stop listening', 'pause charting', 'stop charting', 'pause dictation', 'stop dictation', 'go to sleep'] },
    read_back: { label: 'Read back the last entry', say: ['read that back', 'read back', 'repeat that', 'what did you chart'] },
    switch_eye: { label: 'Switch to the other eye', say: ['other eye', 'switch eyes', 'switch eye', 'fellow eye', 'next eye'] },
  };

  /* ── Status words for updates ("the tear has healed") ───────────────────── */
  CH.statuses = {
    sealed: { label: 'sealed', say: ['has healed', 'is healed', 'healed', 'is sealed', 'sealed', 'well sealed', 'well treated', 'is flat', 'surrounded by laser', 'well lasered', 'lasered', 'treated'] },
    resolved: { label: 'resolved', say: ['has resolved', 'is resolved', 'resolved', 'has cleared', 'cleared', 'is gone', 'gone'] },
    stable: { label: 'stable', say: ['is stable', 'stable', 'unchanged', 'no change'] },
    worse: { label: 'worse', say: ['is worse', 'worse', 'progressed', 'has progressed', 'larger', 'extended'] },
  };

  /* ── Geometry helpers ───────────────────────────────────────────────────── */
  const TAU = Math.PI * 2;
  const geo = (CH.geo = {});

  /** Wrap any hour value into (0, 12]. */
  geo.normClock = function (h) {
    const x = (((h % 12) + 12) % 12);
    return x < 1e-9 ? 12 : x;
  };
  /** Radians clockwise from 12 o'clock. */
  geo.clockAngle = function (h) { return (geo.normClock(h) % 12) * (TAU / 12); };
  /** Unit-space point at radius r, clock h. */
  geo.polar = function (r, h) {
    const a = geo.clockAngle(h);
    return { x: r * Math.sin(a), y: -r * Math.cos(a) };
  };
  /** Clock hour of a unit-space point. */
  geo.pointClock = function (x, y) {
    let a = Math.atan2(x, -y);
    if (a < 0) a += TAU;
    return geo.normClock(a / (TAU / 12));
  };
  /** Clockwise hours from `from` to `to` (0 when equal). */
  geo.span = function (from, to) { return (((to - from) % 12) + 12) % 12; };
  geo.mid = function (from, to) { return geo.normClock(from + geo.span(from, to) / 2); };
  /** 2.5 → "2:30" */
  geo.fmtClock = function (h) {
    h = geo.normClock(h);
    let H = Math.floor(h + 1e-6);
    let m = Math.round((h - H) * 60);
    if (m === 60) { H += 1; m = 0; }
    if (H === 0) H = 12;
    if (H > 12) H -= 12;
    return H + ':' + String(m).padStart(2, '0');
  };
  /** Clock hour for a quadrant word in a given eye. */
  geo.quadrantClock = function (eye, q) {
    const od = { superior: 12, inferior: 6, nasal: 3, temporal: 9, superonasal: 1.5, inferonasal: 4.5, inferotemporal: 7.5, superotemporal: 10.5 };
    if (!(q in od)) return null;
    const h = od[q];
    return eye === 'OS' ? geo.normClock(12 - h) : h;
  };
  /** Quadrant word for a clock hour in a given eye (for the written note). */
  geo.clockQuadrant = function (eye, h) {
    h = geo.normClock(h);
    const names = ['superior', 'superonasal', 'nasal', 'inferonasal', 'inferior', 'inferotemporal', 'temporal', 'superotemporal'];
    const hod = eye === 'OS' ? geo.normClock(12 - h) : h;
    const idx = Math.round(((hod % 12) / 12) * 8) % 8;
    return names[idx];
  };

  /** A finite number, or null for anything else (strings, arrays, NaN). */
  function finite(v) { return typeof v === 'number' && isFinite(v) ? v : null; }

  function fundusLen(v, unit) {
    if (v == null) return null;
    return unit === 'mm' ? v * CH.FUNDUS.MM : v * CH.FUNDUS.DD;
  }

  /** Disc centre in unit space for an eye. */
  geo.discCenter = function (eye) {
    return { x: (eye === 'OS' ? -1 : 1) * CH.FUNDUS.DISC_X, y: CH.FUNDUS.DISC_Y };
  };

  /**
   * Resolve a fundus finding to chart geometry (unit space, fractions of R).
   * Returns { placed, x, y, clock, r, from, to, span, full, rInner, rOuter, w, h, assumed[] }.
   * placed=false means the location was never said and there is no convention
   * for it: list it, flag it, do not draw it.
   */
  geo.resolveFundus = function (f) {
    const FU = CH.FUNDUS;
    const def = CH.lesions[f.type] || {};
    const loc = f.loc || {};
    const assumed = [];
    const out = { placed: true, full: !!loc.full, assumed };

    let clock = finite(loc.clock);
    let from = finite(loc.clockFrom);
    let to = finite(loc.clockTo);
    // a scleral buckle named with no extent is drawn all the way round, and flagged as assumed
    if (f.type === 'buckle' && !out.full && clock == null && from == null && to == null) { out.full = true; assumed.push('extent'); }
    if (out.full) { from = 12; to = 12; if (clock == null) clock = 12; }
    else if (from != null && to != null && clock == null) clock = geo.mid(from, to);

    // radial
    let r = null;
    let at = loc.at || null;
    let pt = null;
    const zone = loc.zone ? CH.zones.fundus[loc.zone] : null;
    if (typeof loc.r === 'number') r = loc.r;
    else if (loc.ref && (loc.ref.landmark === 'ora' || loc.ref.landmark === 'equator')) {
      const base = loc.ref.landmark === 'ora' ? FU.R_ORA : FU.R_EQ;
      const d = fundusLen(loc.ref.dist, loc.ref.unit) || 0;
      r = base + (loc.ref.dir === 'anterior' ? d : -d);
    } else if (loc.ref && (loc.ref.landmark === 'disc' || loc.ref.landmark === 'fovea')) {
      const base = loc.ref.landmark === 'disc' ? geo.discCenter(f.eye) : { x: 0, y: 0 };
      const d = fundusLen(loc.ref.dist, loc.ref.unit) || 0;
      const dir = typeof loc.ref.dir === 'number' ? loc.ref.dir : (clock != null ? clock : null);
      if (dir != null) {
        const v = geo.polar(d, dir);
        pt = { x: base.x + v.x, y: base.y + v.y };
        const far = Math.hypot(pt.x, pt.y);
        const lim = FU.R_PP * 0.985;
        if (far > lim) { pt.x *= lim / far; pt.y *= lim / far; }
      } else at = loc.ref.landmark;
    } else if (zone) {
      if (zone.at) at = at || zone.at; else r = zone.r;
    }

    if (r == null && !at && !pt) {
      if (def.at) at = def.at;
      else if (def.zone && CH.zones.fundus[def.zone]) {
        const z = CH.zones.fundus[def.zone];
        if (z.at) at = z.at; else { r = z.r; if (def.geom !== 'global' && !def.fixedZone) assumed.push('zone'); }
      }
    }
    if (clock == null && !at && !pt) {
      if (typeof def.clock === 'number') clock = def.clock;
      else if (typeof def.clock === 'string') clock = geo.quadrantClock(f.eye, def.clock);
    }

    if (at === 'fovea') pt = pt || { x: 0, y: 0 };
    if (at === 'disc') pt = pt || geo.discCenter(f.eye);

    if (pt) {
      out.x = pt.x; out.y = pt.y;
      out.r = Math.hypot(pt.x, pt.y);
      out.clock = out.r > 1e-6 ? geo.pointClock(pt.x, pt.y) : 12;
    } else if (clock != null && r != null) {
      r = Math.max(0, Math.min(FU.R_PP * 0.985, r));
      const p = geo.polar(r, clock);
      out.x = p.x; out.y = p.y; out.r = r; out.clock = geo.normClock(clock);
    } else if (def.geom === 'global') {
      out.x = 0; out.y = 0; out.r = 0; out.clock = 12;
    } else {
      out.placed = false;
      if (clock == null) assumed.push('clock');
      return out;
    }

    // size
    const size = f.size || def.size || null;
    if (!f.size && def.size && def.geom !== 'global') assumed.push('size');
    let w = null, h = null;
    if (size && size.unit !== 'ch') {
      w = fundusLen(size.w, size.unit);
      h = size.h != null ? fundusLen(size.h, size.unit) : w;
    }

    if (typeof def.percent === 'number') {
      const pct = f.attrs ? finite(f.attrs.percent) : null;
      out.percent = pct != null ? Math.max(0, Math.min(100, pct)) : def.percent;
      if (pct == null) assumed.push('percent');
    }
    // a global lesion keeps its extent when one was said ("PRP from 4 to 8")
    if (def.geom === 'global' && (out.full || (from != null && to != null))) {
      out.from = out.full ? 12 : geo.normClock(from);
      out.to = out.full ? 12 : geo.normClock(to);
      out.span = out.full ? 12 : geo.span(from, to) || 12;
    }
    // angular extent for arcs and sectors
    if (def.geom === 'arc' || def.geom === 'sector') {
      if (out.full) { out.from = 12; out.to = 12; out.span = 12; }
      else if (from != null && to != null) { out.from = geo.normClock(from); out.to = geo.normClock(to); out.span = geo.span(from, to) || 12; }
      else {
        let spanH;
        if (size && size.unit === 'ch') spanH = size.w;
        else if (w != null && out.r > 0.05) spanH = w / (out.r * (TAU / 12));
        else spanH = 1;
        if (!f.size) { if (assumed.indexOf('size') < 0) assumed.push('extent'); else assumed[assumed.indexOf('size')] = 'extent'; }
        spanH = Math.min(12, Math.max(0.3, spanH));
        out.span = spanH;
        out.from = geo.normClock(out.clock - spanH / 2);
        out.to = geo.normClock(out.clock + spanH / 2);
        if (spanH >= 12) out.full = true;
      }
      if (out.span >= 12) out.full = true;
    }
    if (def.geom === 'sector') {
      out.rOuter = FU.R_ORA;
      const macula = f.attrs ? f.attrs.maculaOn : undefined;
      const saidWhere = typeof loc.r === 'number' || !!zone || !!(loc.ref && r != null);
      const zi = assumed.indexOf('zone');
      if (def.local) {
        // a localised elevation (tractional detachment): a band around its own radius, not out to the ora
        out.rInner = Math.max(0, out.r - 0.12);
        out.rOuter = Math.min(FU.R_ORA, out.r + 0.16);
      } else if (macula === false) { out.rInner = 0; if (zi >= 0) assumed.splice(zi, 1); }
      else if (saidWhere) out.rInner = Math.min(out.r, FU.R_ORA - 0.08);
      else if (macula === true) { out.rInner = 0.2; if (zi >= 0) assumed.splice(zi, 1); }
      else if (out.full) { out.rInner = 0; if (zi >= 0) assumed.splice(zi, 1); }
      else { out.rInner = CH.zones.fundus[def.zone || 'post_equator'].r; if (zi < 0) assumed.push('zone'); }
    }
    if (def.geom === 'arc') {
      const band = h != null && size && size.unit !== 'ch' && size.h != null ? h : 0.06;
      out.rInner = Math.max(0, out.r - band / 2);
      out.rOuter = Math.min(FU.R_PP, out.r + band / 2);
    }
    out.w = w != null ? Math.max(w, FU.MIN_GLYPH) : FU.MIN_GLYPH;
    out.h = h != null ? Math.max(h, FU.MIN_GLYPH) : out.w;
    return out;
  };

  /**
   * Resolve an anterior-segment finding (mm from the corneal centre).
   * `pupilR` is the pupil radius in mm for this eye (defaults to CH.ANTERIOR.R_PUPIL).
   * Same return shape as resolveFundus; level lesions also get `height` (mm).
   */
  geo.resolveAnterior = function (f, pupilR) {
    const A = CH.ANTERIOR;
    const def = CH.lesions[f.type] || {};
    const loc = f.loc || {};
    const assumed = [];
    const out = { placed: true, full: !!loc.full, assumed };
    const pr = pupilR || A.R_PUPIL;
    const zr = z => (z && z.r === 'pupil' ? pr : z ? z.r : null);

    if (def.geom === 'level') {
      const h0 = f.size ? finite(f.size.w) : null;
      const said = h0 != null && h0 > 0;
      out.height = Math.min(2 * A.R_LIMBUS, said ? h0 : (def.size ? def.size.w : 1));
      if (!said) assumed.push('size');
      out.x = 0; out.y = A.R_LIMBUS - out.height / 2; out.r = out.y; out.clock = 6;
      out.w = out.height; out.h = out.height;
      return out;
    }

    let clock = finite(loc.clock);
    let from = finite(loc.clockFrom);
    let to = finite(loc.clockTo);
    // a sign that is all-round by default (injection, arcus, rubeosis) is drawn all-round when no extent was said
    const roundByDefault = def.geom === 'arc' && def.size && def.size.unit === 'ch' && def.size.w >= 12;
    if (!out.full && roundByDefault && clock == null && from == null && to == null && !(f.size && f.size.unit === 'ch')) { out.full = true; assumed.push('extent'); }
    if (out.full) { from = 12; to = 12; if (clock == null) clock = 12; }
    else if (from != null && to != null && clock == null) clock = geo.mid(from, to);

    let r = null;
    const zone = loc.zone ? CH.zones.anterior[loc.zone] : null;
    if (typeof loc.r === 'number') r = loc.r;
    else if (loc.ref && loc.ref.landmark === 'limbus') {
      const d = loc.ref.dist || 0;
      const outside = loc.ref.dir === 'outside' || loc.ref.dir === 'posterior' || def.cat === 'conj';
      r = A.R_LIMBUS + (outside ? d : -d);
    } else if (zone) r = zr(zone);

    if (r == null) {
      if (typeof def.r === 'number') r = def.r;
      else if (def.zone && CH.zones.anterior[def.zone]) { r = zr(CH.zones.anterior[def.zone]); if (def.geom !== 'global' && r > 0 && !def.fixedZone) assumed.push('zone'); }
    }
    if (clock == null) {
      if (typeof def.clock === 'number') clock = def.clock;
      else if (typeof def.clock === 'string') { clock = geo.quadrantClock(f.eye, def.clock); assumed.push('clock'); }
    }

    if (def.geom === 'global') { out.x = 0; out.y = 0; out.r = 0; out.clock = 12; }
    else if (r != null && (r < 0.05 || clock != null)) {
      r = Math.max(0, Math.min(A.R_MAX, r));
      const p = geo.polar(r, clock != null ? clock : 12);
      out.x = p.x; out.y = p.y; out.r = r; out.clock = clock != null ? geo.normClock(clock) : 12;
    } else {
      out.placed = false;
      assumed.push('clock');
      return out;
    }

    const size = f.size || def.size || null;
    if (!f.size && def.size && def.geom !== 'global') assumed.push('size');
    let w = null, h = null;
    if (size && size.unit !== 'ch') { w = size.w; h = size.h != null ? size.h : size.w; }

    if (def.geom === 'arc') {
      if (out.full) { out.from = 12; out.to = 12; out.span = 12; }
      else if (from != null && to != null) { out.from = geo.normClock(from); out.to = geo.normClock(to); out.span = geo.span(from, to) || 12; }
      else {
        let spanH = size && size.unit === 'ch' ? size.w : (w != null && out.r > 0.3 ? w / (out.r * (TAU / 12)) : 1);
        spanH = Math.min(12, Math.max(0.3, spanH));
        if (!f.size) { const i = assumed.indexOf('size'); if (i >= 0) assumed[i] = 'extent'; else assumed.push('extent'); }
        out.span = spanH;
        out.from = geo.normClock(out.clock - spanH / 2);
        out.to = geo.normClock(out.clock + spanH / 2);
      }
      if (out.span >= 12) out.full = true;
      // radial depth of the band, mm (size.h when the unit is clock hours means mm of radial reach)
      const depth = size && size.h != null ? size.h : 1.2;
      out.depth = depth;
      if (def.zone === 'conj') {
        // conjunctival bands are centred on their radius and never cross onto the cornea
        out.rInner = Math.max(A.R_LIMBUS + 0.1, out.r - depth / 2);
        out.rOuter = Math.min(A.R_MAX, out.r + depth / 2);
      } else {
        out.rInner = Math.max(0, out.r - depth);
        out.rOuter = out.r;
      }
    }
    out.w = w != null ? Math.max(w, A.MIN_GLYPH) : A.MIN_GLYPH;
    out.h = h != null ? Math.max(h, A.MIN_GLYPH) : out.w;
    return out;
  };

  geo.resolve = function (f, pupilR) {
    return f.chart === 'anterior' ? geo.resolveAnterior(f, pupilR) : geo.resolveFundus(f);
  };

  /** Unit-space point → SVG pixel for each chart. */
  geo.fundusPx = function (x, y) { const F = CH.FUNDUS; return { x: F.CX + x * F.R, y: F.CY + y * F.R }; };
  geo.anteriorPx = function (x, y) { const A = CH.ANTERIOR; return { x: A.CX + x * A.PX_PER_MM, y: A.CY + y * A.PX_PER_MM }; };
  /** SVG pixel → { clock, r } in that chart's units. */
  geo.fundusFromPx = function (px, py) {
    const F = CH.FUNDUS; const x = (px - F.CX) / F.R; const y = (py - F.CY) / F.R;
    return { x, y, r: Math.hypot(x, y), clock: geo.pointClock(x, y) };
  };
  geo.anteriorFromPx = function (px, py) {
    const A = CH.ANTERIOR; const x = (px - A.CX) / A.PX_PER_MM; const y = (py - A.CY) / A.PX_PER_MM;
    return { x, y, r: Math.hypot(x, y), clock: geo.pointClock(x, y) };
  };
  /** Nearest named zone for a radius (used when a lesion is dragged). */
  geo.nearestZone = function (chart, r) {
    let best = null, bd = Infinity;
    const zs = CH.zones[chart];
    for (const k in zs) {
      const z = zs[k];
      if (typeof z.r !== 'number') continue;
      const d = Math.abs(z.r - r);
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  };

  /* ── Record ─────────────────────────────────────────────────────────────── */
  const schema = (CH.schema = {});
  schema.emptyEye = function () {
    return {
      va: { sc: '', cc: '', ph: '', near: '' },
      iop: { value: '', method: '', time: '' },
      pupil: { size: '', reaction: '', rapd: '' },
      motility: '', cvf: '',
      rx: {
        auto: { sph: '', cyl: '', axis: '' },
        manifest: { sph: '', cyl: '', axis: '', add: '', va: '' },
        present: { sph: '', cyl: '', axis: '', add: '' },
      },
      sle: { lids: '', conj: '', cornea: '', ac: '', cells: '', flare: '', iris: '', lens: '', ns: '', cortical: '', psc: '' },
      angle: { vanHerick: '' },
      fundus: { vitreous: '', disc: '', cdr: '', macula: '', vessels: '', periphery: '', pvr: '' },
      oct: { findings: '', cst: '' },
      inj: { drug: '', number: '', interval: '', site: '', note: '' },
    };
  };
  schema.emptyRecord = function () {
    return {
      version: 1,
      patient: { name: '', mrn: '', dob: '', sex: '', referredBy: '' },
      visit: { date: '', examiner: '', dilation: '', method: '', procedure: '' },
      history: {
        cc: '', hpi: '', ocular: '', meds: '', allergies: '', family: '',
        systemic: { dm: '', htn: '', cardiac: '', thyroid: '', autoimmune: '', anticoag: '', other: '' },
        familyHx: { glaucoma: '', rd: '', amd: '', blindness: '' },
      },
      eyes: { OD: schema.emptyEye(), OS: schema.emptyEye() },
      findings: [],
      assessment: '', plan: '', followUp: '',
    };
  };
  /** Read / write a dotted path on an object. */
  schema.get = function (obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); };
  schema.set = function (obj, path, value) {
    const ks = path.split('.');
    let o = obj;
    for (let i = 0; i < ks.length - 1; i++) { if (o[ks[i]] == null || typeof o[ks[i]] !== 'object') o[ks[i]] = {}; o = o[ks[i]]; }
    o[ks[ks.length - 1]] = value;
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = CH;
})(typeof window !== 'undefined' ? window : globalThis);
