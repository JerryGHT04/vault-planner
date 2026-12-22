// Build volumes in mm (nominal; check yours, and use "custom" if it differs).
// slinger: the bed moves along Y, so tall parts stand with their long side along Y.
// bambu: the 3MF also carries Bambu Studio presets for these; other printers keep the slicer's own settings.
const p = (name, bed, slinger = false, bambu = false) => ({ name, bed, slinger, bambu });
export const PRINTER_GROUPS = [
  ['Bambu Lab', { A1: p('A1', [256, 256, 256], true, true), A1mini: p('A1 mini', [180, 180, 180], true, true),
    P1S: p('P1S / X1C', [256, 256, 256], false, true), H2D: p('H2D (single nozzle)', [325, 320, 325], false, true) }],
  ['Prusa', { MK4: p('MK4 / MK4S', [250, 210, 220], true), MINI: p('MINI+', [180, 180, 180], true),
    COREONE: p('CORE One', [250, 220, 270]), PRUSAXL: p('XL', [360, 360, 360]) }],
  ['Creality', { ENDER3V3: p('Ender-3 V3', [220, 220, 250], true), K1: p('K1 / K1C', [220, 220, 250]),
    K1MAX: p('K1 Max', [300, 300, 300]), K2PLUS: p('K2 Plus', [350, 350, 350]) }],
  ['Elegoo / Anycubic', { CENTAURI: p('Centauri Carbon', [256, 256, 256]), NEPTUNE4: p('Neptune 4 Pro', [225, 225, 265], true),
    NEPTUNE4MAX: p('Neptune 4 Max', [420, 420, 480], true), KOBRA3: p('Kobra 3', [250, 250, 260], true) }],
  ['Qidi / Sovol / Voron', { PLUS4: p('Plus4', [305, 305, 280]), SV08: p('SV08', [350, 350, 345]),
    VORON250: p('Voron 2.4 250', [250, 250, 250]), VORON300: p('Voron 2.4 300', [300, 300, 300]), VORON350: p('Voron 2.4 350', [350, 350, 350]) }],
];
export const PRINTERS = Object.assign({}, ...PRINTER_GROUPS.map(([brand, list]) => Object.fromEntries(
  Object.entries(list).map(([k, v]) => [k, { ...v, full: `${brand.includes('/') ? '' : brand + ' '}${v.name}` }]))));
