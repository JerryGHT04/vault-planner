// Drawer grid dividers, after "Grid Dividers/01. INSTRUCTIONS" and the box floors themselves.
// The box floor is a grid of pin holes 10.5 mm apart; a divider's number is its length in holes.
export const HOLE = 10.5;
const WIDTH = { S: 12, M: 20, L: 26, XL: 32 };       // holes across (XL boxes: 32 usable along the whole depth)
const SHORTEST = 5, CROSS = 3;                       // no divider under 5 holes; a cross divider takes 3 rows

/* split `total` holes into k dividers and k+1 open runs, as evenly as possible */
function split(total, k) {
  const open = total - CROSS * k, base = Math.floor(open / (k + 1)), rest = open % (k + 1);
  const runs = [], mids = [];
  let at = 0;
  for (let i = 0; i <= k; i++) {
    const len = base + (i < rest ? 1 : 0);
    runs.push({ from: at, len });
    at += len;
    if (i < k) { mids.push(at + 1); at += CROSS; }
  }
  return { runs, mids };
}

/* family 'S' | 'M' | 'L' | 'XL', depth n = 3..7 (4n holes); null when the family has no hole grid we know.
   across = full-width dividers, along = front-to-back ones, cut to fit between the cross dividers.
   Dividers go wall to wall: the download has no "border parts", so this is the instructions' option 1. */
export function gridPlan(family, n, across, along) {
  const W = WIDTH[family], D = 4 * n;
  if (!W || !(n >= 3 && n <= 7)) return null;
  const want = (v) => Math.max(0, Math.floor(+v || 0));
  const a = Math.min(want(across), Math.floor(D / CROSS)), b = Math.min(want(along), Math.floor(W / CROSS));
  const rows = split(D, a), cols = split(W, b);
  return { W, D, a, b, crossLen: Math.min(W, 32), crossRows: rows.mids, segments: rows.runs, alongCols: cols.mids,
    fits: a === want(across) && b === want(along), short: b ? rows.runs.filter((r) => r.len < SHORTEST) : [] };
}
