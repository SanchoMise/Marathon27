// Moteur de tracé : géométrie, itinéraires, boucles, tracés habituels, GPX. Aucun accès à la page.
// Un point = [lon, lat]. Un parcours = boucle fermée { pts: [...], legs: [{ c: [[lon, lat]...], d: mètres }] } ; legs[i] va de pts[i] à pts[i+1], le dernier revient à pts[0].

/* ---------- Services ---------- */
const ROUTER = 'https://routing.openstreetmap.de/routed-foot/route/v1/driving/';
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const GEOCODER = 'https://data.geopf.fr/geocodage/search';
const GAP = 1100; // conditions de routing.openstreetmap.de : 1 requête par seconde au maximum
let chain = Promise.resolve(), last = 0;
const sleep = t => new Promise(r => setTimeout(r, t));
export class TraceError extends Error {}
const stopped = signal => { if (signal && signal.aborted) throw new DOMException('Arrêté', 'AbortError'); };

async function getJson(url, opts = {}, ms = 15000) {
  const { signal, ...rest } = opts, ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms), stop = () => ctl.abort();
  if (signal) signal.addEventListener('abort', stop);
  try {
    const r = await fetch(url, { ...rest, signal: ctl.signal });
    if (r.status === 429) throw new TraceError('Le service d’itinéraires est très sollicité. Réessaie dans une minute.');
    const j = await r.json().catch(() => null);
    if (!j) throw new TraceError('Le service ne répond pas correctement. Réessaie plus tard.');
    return j;
  } catch (e) {
    stopped(signal);
    if (e instanceof TraceError) throw e;
    throw new TraceError('Connexion impossible. Vérifie le réseau et réessaie.');
  } finally { clearTimeout(t); if (signal) signal.removeEventListener('abort', stop); }
}
// Toutes les demandes d'itinéraire passent par cette file, une par une et espacées.
function queued(fn, signal) {
  const run = async () => {
    stopped(signal);
    const w = last + GAP - Date.now();
    if (w > 0) await sleep(w);
    stopped(signal);
    last = Date.now();
    return fn();
  };
  const p = chain.then(run, run);
  chain = p.catch(() => {});
  return p;
}
export async function route(pts, signal) {
  const url = ROUTER + pts.map(p => `${p[0].toFixed(6)},${p[1].toFixed(6)}`).join(';') + '?overview=false&steps=true&geometries=geojson&continue_straight=true';
  const j = await queued(() => getJson(url, { signal }), signal);
  if (j.code !== 'Ok') return null; // aucun chemin entre ces points
  return j.routes[0].legs.map(l => {
    const c = [];
    for (const s of l.steps) for (const p of s.geometry.coordinates) if (!c.length || !same(c[c.length - 1], p)) c.push(p);
    return { c, d: lineLen(c) };
  });
}
export async function geocode(q, signal) {
  const j = await getJson(`${GEOCODER}?limit=4&q=${encodeURIComponent(q.trim().slice(0, 200))}`, { signal });
  return (j.features || []).map(f => ({ label: String(f.properties.label || ''), p: f.geometry.coordinates }));
}

/* ---------- Géométrie ---------- */
const same = (a, b) => a[0] === b[0] && a[1] === b[1];
const KY = 111320, kx = lat => KY * Math.cos(lat * Math.PI / 180);
export const dist = (a, b) => Math.hypot((b[0] - a[0]) * kx((a[1] + b[1]) / 2), (b[1] - a[1]) * KY);
export const lineLen = c => { let d = 0; for (let i = 1; i < c.length; i++) d += dist(c[i - 1], c[i]); return d; };
export const move = (p, m, a) => [p[0] + m * Math.sin(a) / kx(p[1]), p[1] + m * Math.cos(a) / KY];
const lerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
export const length = r => r.legs.reduce((s, l) => s + l.d, 0);
export function coords(r) {
  const c = [];
  for (const l of r.legs) for (const p of l.c) if (!c.length || !same(c[c.length - 1], p)) c.push(p);
  return c;
}
const cumul = c => { const s = [0]; for (let i = 1; i < c.length; i++) s.push(s[i - 1] + dist(c[i - 1], c[i])); return s; };
function pointAt(c, s, d) {
  if (d <= 0) return c[0];
  if (d >= s[s.length - 1]) return c[c.length - 1];
  let lo = 0, hi = s.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s[m] <= d) lo = m; else hi = m; }
  return lerp(c[lo], c[hi], (d - s[lo]) / ((s[hi] - s[lo]) || 1));
}
function slice(c, s, a, b) {
  const out = [pointAt(c, s, a)];
  for (let i = 0; i < c.length; i++) if (s[i] > a && s[i] < b) out.push(c[i]);
  out.push(pointAt(c, s, b));
  return out;
}
const leg = c => ({ c, d: lineLen(c) });
export function nearest(c, p) { // point de la ligne le plus proche : { m: écart, at: distance depuis le début, p, i: segment }
  const k = kx(p[1]); let best = { m: Infinity }, run = 0;
  for (let i = 1; i < c.length; i++) {
    const ax = (c[i - 1][0] - p[0]) * k, ay = (c[i - 1][1] - p[1]) * KY, dx = (c[i][0] - c[i - 1][0]) * k, dy = (c[i][1] - c[i - 1][1]) * KY;
    const q = dx * dx + dy * dy, t = q ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / q)) : 0, m = Math.hypot(ax + t * dx, ay + t * dy), L = Math.sqrt(q);
    if (m < best.m) best = { m, at: run + t * L, p: lerp(c[i - 1], c[i], t), i };
    run += L;
  }
  return best;
}
function simplify(c, tol) { // Douglas-Peucker
  const keep = new Uint8Array(c.length); keep[0] = keep[c.length - 1] = 1;
  const st = [[0, c.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let m = 0, k = -1;
    for (let i = a + 1; i < b; i++) { const d = nearest([c[a], c[b]], c[i]).m; if (d > m) { m = d; k = i; } }
    if (m > tol) { keep[k] = 1; st.push([a, k], [k, b]); }
  }
  return c.filter((_, i) => keep[i]);
}
function samples(c, step) { const s = cumul(c), out = []; for (let d = 0; d < s[s.length - 1]; d += step) out.push({ p: pointAt(c, s, d), d }); return out; }

/* ---------- Contrôle qualité ---------- */
// Part du parcours où l'on repasse au même endroit (à 12 m près). Les simples croisements comptent à peine.
// Les 300 premiers et derniers mètres sont tolérés : sortir de chez soi et y rentrer par la même rue est normal.
export function overlap(c) {
  const L = lineLen(c), sm = samples(c, 20), k = kx(c[0][1]), grid = new Map(), R = 12;
  const cell = p => [Math.floor(p[0] * k / R), Math.floor(p[1] * KY / R)];
  sm.forEach(s => { const g = cell(s.p).join(); if (!grid.has(g)) grid.set(g, []); grid.get(g).push(s); });
  let n = 0;
  for (const s of sm) {
    const [x, y] = cell(s.p); let hit = false;
    for (let i = -1; i <= 1 && !hit; i++) for (let j = -1; j <= 1 && !hit; j++)
      for (const o of grid.get(`${x + i},${y + j}`) || []) {
        const g = Math.abs(o.d - s.d);
        if (g < 100 || (L - g < 100) || (Math.min(s.d, o.d) < 300 && L - Math.max(s.d, o.d) < 300)) continue;
        if (dist(o.p, s.p) < R) { hit = true; break; }
      }
    if (hit) n++;
  }
  return n / sm.length;
}
// Retire les petits crochets autour des points intermédiaires : on entre et on ressort par le même bout de rue.
export function trimSpurs(r) {
  for (let i = 1; i < r.pts.length; i++) {
    const a = r.legs[i - 1].c, b = r.legs[i].c; let cut = false;
    while (a.length > 2 && b.length > 2 && same(a[a.length - 2], b[1])) { a.pop(); b.shift(); cut = true; }
    if (cut) { r.pts[i] = b[0]; r.legs[i - 1].d = lineLen(a); r.legs[i].d = lineLen(b); }
  }
  return r;
}

/* ---------- Grands axes (OpenStreetMap, via Overpass) ---------- */
// Une seule demande par recherche, limitée aux abords des parcours trouvés.
export async function majorRoads(lines, signal) {
  const q = lines.map(c => {
    const pts = simplify(c, 12).map(p => `${p[1].toFixed(5)},${p[0].toFixed(5)}`).join(',');
    return `way[highway~"^(motorway|trunk|primary|secondary)(_link)?$"](around:30,${pts});`;
  }).join('');
  const j = await getJson(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: `[out:json][timeout:20];(${q});out tags geom qt;` }), signal }, 25000);
  if (!Array.isArray(j.elements) || (j.remark && /error/i.test(j.remark))) throw new TraceError('Grands axes indisponibles.');
  return j.elements.filter(w => w.geometry && (w.tags || {}).tunnel !== 'yes').map(w => w.geometry.filter(Boolean).map(g => [g.lon, g.lat]));
}
// Part du parcours qui longe un grand axe : à moins de 18 m et dans le même sens. Le traverser ne compte pas.
export function majorShare(c, roads) {
  const segs = new Map(), k = kx(c[0][1]), G = 40;
  const cell = (x, y) => `${Math.floor(x / G)},${Math.floor(y / G)}`;
  for (const w of roads) for (let i = 1; i < w.length; i++) {
    const a = [w[i - 1][0] * k, w[i - 1][1] * KY], b = [w[i][0] * k, w[i][1] * KY], n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 20) || 1, seen = new Set();
    for (let t = 0; t <= n; t++) { const g = cell(a[0] + (b[0] - a[0]) * t / n, a[1] + (b[1] - a[1]) * t / n); if (!seen.has(g)) { seen.add(g); if (!segs.has(g)) segs.set(g, []); segs.get(g).push([a, b]); } }
  }
  const sm = samples(c, 20); let n = 0;
  for (let i = 1; i < sm.length; i++) {
    const p = [sm[i].p[0] * k, sm[i].p[1] * KY], q = [sm[i - 1].p[0] * k, sm[i - 1].p[1] * KY], ux = p[0] - q[0], uy = p[1] - q[1], ul = Math.hypot(ux, uy) || 1;
    let hit = false;
    for (let x = -1; x <= 1 && !hit; x++) for (let y = -1; y <= 1 && !hit; y++)
      for (const [a, b] of segs.get(cell(p[0] + x * G, p[1] + y * G)) || []) {
        const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy); if (!l) continue;
        const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (l * l)));
        if (Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]) < 18 && Math.abs(ux * dx + uy * dy) / (ul * l) > .85) { hit = true; break; }
      }
    if (hit) n++;
  }
  return n / Math.max(1, sm.length - 1);
}

/* ---------- Boucles nouvelles ---------- */
const TOL = .05, MAX_OVER = .04, MAX_MAJOR = .4;
export const CALM = .2; // au-delà, l'app le signale
const fits = (r, km) => Math.abs(length(r) / (km * 1000) - 1) <= TOL;
function ring(start, r, a) { // cercle qui passe par le départ, centre dans la direction a
  const c = move(start, r, a);
  return [1, 2, 3].map(k => move(c, r, a + Math.PI + k * Math.PI / 2));
}
async function loopTo(start, km, a, budget, signal) {
  let f = .75, dirty = 0;
  for (let i = 0; i < 3 && budget.n > 0; i++) {
    budget.n--;
    const pts = [start, ...ring(start, km * 1000 * f / (2 * Math.PI), a)], legs = await route([...pts, start], signal);
    if (!legs) { f *= .85; continue; }
    const snapped = legs[0].c[0];
    if (dist(snapped, start) > 400) throw new TraceError('Aucun chemin à pied près de ce départ. Choisis un autre point.');
    const r = trimSpurs({ pts: legs.map(l => l.c[0]), legs });
    const L = length(r), D = km * 1000, clean = overlap(coords(r)) <= MAX_OVER;
    if (fits(r, km)) return clean ? r : null;
    if (!clean && ++dirty === 2) return null; // direction sans issue : on passe à la suivante
    // Belle boucle mais trop courte ou trop longue : on n'ajuste qu'un morceau, la redessiner en entier la casserait souvent.
    if (clean && L > D * .65 && L < D * 1.5) {
      const c = coords(r);
      for (const at of L < D ? [.5, .3, .7] : [.35, .15, .55]) {
        if (budget.n <= 0) break;
        const t = L < D ? await extend(c, D - L, at, 1, budget, signal) : await shorten(c, L - D, at, budget, signal);
        if (t && fits(t, km) && overlap(coords(t)) <= MAX_OVER) return t;
      }
    }
    f *= Math.max(.5, Math.min(1.6, km * 1000 / length(r)));
  }
  return null;
}

/* ---------- Tracés habituels ---------- */
export function fromLine(c) { // ligne fermée -> parcours modifiable, avec un point tous les cinquièmes
  return fromLegs([c]);
}
function fromLegs(parts) { // chaque morceau est redécoupé pour rester modifiable
  const total = parts.reduce((s, c) => s + lineLen(c), 0), legs = [];
  for (const c of parts) {
    const s = cumul(c), L = s[s.length - 1]; if (L < 1) continue;
    const n = Math.max(1, Math.round(L / (total / 6)));
    for (let i = 0; i < n; i++) legs.push(leg(slice(c, s, L * i / n, L * (i + 1) / n)));
  }
  return { pts: legs.map(l => l.c[0]), legs };
}
function rotate(c, at) { const s = cumul(c), L = s[s.length - 1]; return at < 30 || at > L - 30 ? c : [...slice(c, s, at, L), ...slice(c, s, 0, at).slice(1)]; }
const splice = (c, s, a, b, mid) => fromLegs([slice(c, s, 0, a), ...mid, slice(c, s, b, s[s.length - 1])]);

// Allonge : on quitte le tracé en A, on fait un détour vers l'extérieur, on le reprend en B.
async function extend(c, need, at, side, budget, signal) {
  const s = cumul(c), L = s[s.length - 1], w = Math.min(L * .25, Math.max(300, need / 2));
  const a = Math.max(L * .03, at * L - w / 2), b = Math.min(L * .97, a + w), A = pointAt(c, s, a), B = pointAt(c, s, b);
  const dx = (B[0] - A[0]) * kx(A[1]), dy = (B[1] - A[1]) * KY, straight = Math.hypot(dx, dy);
  if (straight < 40) return null;
  const mid = c.reduce((m, p) => [m[0] + p[0] / c.length, m[1] + p[1] / c.length], [0, 0]), M = lerp(A, B, .5);
  const n1 = Math.atan2(dy, -dx), out = move(M, 50, n1), dir = (dist(out, mid) > dist(M, mid) ? n1 : n1 + Math.PI) + (side < 0 ? Math.PI : 0); // perpendiculaire à AB
  let h = Math.max(40, ((b - a + need) / 1.3 - straight) / 2);
  for (let i = 0; i < 3 && budget.n > 0; i++) {
    budget.n--;
    const legs = await route([A, move(A, h, dir), move(B, h, dir), B], signal);
    if (!legs) return null;
    const det = trimSpurs({ pts: legs.map(l => l.c[0]), legs }), got = length(det) - (b - a);
    if (Math.abs(got - need) <= (L + need) * TOL * .9) return splice(c, s, a, b, det.legs.map(l => l.c));
    h = Math.max(20, h + (need - got) / 2.6);
  }
  return null;
}
// Raccourcit : on remplace le morceau A-B par un chemin plus direct.
async function shorten(c, cut, at, budget, signal) {
  const s = cumul(c), L = s[s.length - 1], a = at * L; let k = 1.25;
  for (let i = 0; i < 3 && budget.n > 0; i++) {
    let b = 0; const A = pointAt(c, s, a);
    for (let w = cut; a + w <= L * .97; w += 25) if (w - k * dist(A, pointAt(c, s, a + w)) >= cut) { b = a + w; break; }
    if (!b) return null;
    const B = pointAt(c, s, b), straight = dist(A, B);
    if (straight < 25) return splice(c, s, a, b, [[A, B]]); // aller-retour : on fait demi-tour plus tôt
    budget.n--;
    const legs = await route([A, B], signal);
    if (!legs) return null;
    if (Math.abs(b - a - legs[0].d - cut) <= (L - cut) * TOL * .9) return splice(c, s, a, b, [legs[0].c]);
    k = Math.max(1, legs[0].d / straight);
  }
  return null;
}
async function adapt(u, km, start, budget, signal, want) {
  let c = u.c;
  const near = start && nearest(c, start);
  if (near) c = rotate(c, near.at);
  const L = lineLen(c), D = km * 1000, base = overlap(c), out = [];
  const add = (r, how) => { if (r && fits(r, km) && overlap(coords(r)) <= base + MAX_OVER) out.push({ r, usual: u.name, how, away: near ? near.m : 0, base: c }); };
  if (Math.abs(L / D - 1) <= TOL) add(fromLine(c), 'tel quel');
  const need = D - L;
  if (need > 0 && need > D * .7) return out; // trop court : le détour serait plus long que le tracé lui-même
  if (need > D * TOL) for (const [at, side] of [[.5, 1], [.3, 1], [.7, 1], [.5, -1], [.2, 1], [.8, 1]]) { if (out.length >= want || budget.n <= 0) break; add(await extend(c, need, at, side, budget, signal), `allongé de ${fmt(need)}`); }
  else if (need < -D * TOL) for (const at of [.35, .15, .55, .25, .05]) { if (out.length >= want || budget.n <= 0) break; add(await shorten(c, -need, at, budget, signal), `raccourci de ${fmt(-need)}`); }
  return out;
}
const fmt = m => (m < 950 ? `${Math.round(m / 50) * 50} m` : `${(m / 1000).toFixed(1).replace('.', ',')} km`);

/* ---------- Parcours préparés ---------- */
// Coupe la fin d'un parcours : [partie courue, marche jusqu'au départ].
export function splitEnd(c, m) {
  const s = cumul(c), L = s[s.length - 1];
  return m > 0 && L > m * 3 ? [slice(c, s, 0, L - m), slice(c, s, L - m, L)] : [c, null];
}
// Aller-retour sur la même ligne : demi-tour à la moitié de la distance voulue.
export function outBack(c, km) {
  const s = cumul(c), half = km * 500;
  if (half > s[s.length - 1] * (1 + TOL)) return null;
  const go = slice(c, s, 0, Math.min(half, s[s.length - 1]));
  return fromLegs([go, go.slice().reverse()]);
}
// Parcours déjà à la bonne distance, sans rien demander au réseau : le plus proche d'abord.
// Fractionné : l'aller-retour passe en tête. Sortie longue : les boucles longues passent en tête ; ailleurs, elles passent après les autres.
export function ready({ start, km, usual, quality, long, walk = () => 0 }) { // walk(u) : mètres de marche à la fin
  const own = usual.filter(u => !start || dist(u.c[0], start) <= 400), D = km * 1000;
  const loops = own.filter(u => u.g && !u.out).map(u => ({ r: { ...fromLine(u.c), w: u.w }, m: length(fromLine(u.c)) - walk(u), usual: u.name, how: '', mine: true, far: !!u.long })).filter(x => Math.abs(x.m / D - 1) <= TOL).sort((a, b) => (a.far !== b.far ? (a.far === !!long ? -1 : 1) : Math.abs(a.m - D) - Math.abs(b.m - D)));
  const backs = own.filter(u => u.out).map(u => ({ r: outBack(u.c, km + walk(u) / 1000), usual: u.name, how: `demi-tour à ${fmt((D + walk(u)) / 2)}`, mine: true })).filter(x => x.r);
  return (quality ? [...backs, ...loops] : [...loops, ...backs]).slice(0, 3);
}

/* ---------- Recherche ---------- */
const similar = (a, b) => { const s = samples(coords(a), 100); return s.filter(x => nearest(coords(b), x.p).m < 40).length / s.length > .85; };
// Tracés habituels d'abord, puis boucles nouvelles pour compléter jusqu'à 3.
export async function search({ start, km, usual = [], onStep = () => {}, signal }) {
  const why = { major: 0, none: 0 }, picked = []; let checked = true;
  const verify = async list => {
    if (!list.length) return;
    try { onStep('Je vérifie les grands axes…'); const roads = await majorRoads(list.map(x => coords(x.r)), signal); list.forEach(x => { x.major = majorShare(coords(x.r), roads); if (x.base) x.baseMajor = majorShare(x.base, roads); }); }
    catch (e) { stopped(signal); checked = false; list.forEach(x => { x.major = null; }); }
  };
  const near = usual.filter(u => !u.out).map(u => ({ u, m: start ? nearest(u.c, start).m : 0, gap: Math.abs(lineLen(u.c) / 1000 - km) })).filter(x => x.m <= 800).sort((a, b) => a.gap - b.gap).slice(0, 3);
  const cand = [];
  for (const [i, x] of near.entries()) {
    onStep(`J’adapte « ${x.u.name} »…`);
    const left = near.length - i, want = Math.ceil((3 - cand.length) / left);
    cand.push(...await adapt(x.u, km, start, { n: 8 }, signal, want));
  }
  await verify(cand);
  // Sur un tracé habituel, seuls les morceaux ajoutés sont jugés : tes propres routes restent ton choix.
  for (const x of cand) if (x.major == null || x.major <= Math.max(CALM, (x.baseMajor || 0) + .08)) picked.push(x); else why.major++;
  const from = start || (near[0] && near[0].u.c[0]);
  if (from) {
    const budget = { n: 32 }, turn = Math.random() * 2 * Math.PI, dirs = Array.from({ length: 14 }, (_, i) => turn + i * 2.4); // angle d'or : directions bien réparties
    const spare = []; let goal = 5; // on compare plus de boucles qu'il n'en faut, pour garder les plus calmes
    while (picked.length < 3 && dirs.length && budget.n > 0) {
      const batch = [];
      while (batch.length < goal && dirs.length && budget.n > 0) {
        const n = picked.length + spare.length + batch.length;
        onStep(n ? `Je compare des boucles… ${n} trouvée${n > 1 ? 's' : ''}` : 'Je cherche des boucles…');
        const r = await loopTo(from, km, dirs.shift(), budget, signal);
        if (!r) why.none++;
        else if (![...picked, ...spare, ...batch].some(x => similar(x.r, r))) batch.push({ r });
      }
      await verify(batch);
      batch.sort((p, q) => (p.major || 0) - (q.major || 0));
      for (const x of batch) { if (picked.length < 3 && (x.major == null || x.major <= CALM)) picked.push(x); else if (x.major == null || x.major <= MAX_MAJOR) spare.push(x); else why.major++; }
      goal = 3;
    }
    spare.sort((p, q) => p.major - q.major);
    while (picked.length < 3 && spare.length) picked.push(spare.shift());
  }
  return { list: picked.slice(0, 3), why, checked };
}

/* ---------- Édition (boucle fermée, indices circulaires) ---------- */
export const clone = r => ({ ...r, pts: r.pts.slice(), legs: r.legs.slice() });
export async function movePoint(r, i, p, signal) {
  const n = r.pts.length, a = (i - 1 + n) % n, z = (i + 1) % n, legs = await route([r.pts[a], p, r.pts[z]], signal);
  if (!legs) throw new TraceError('Aucun chemin à pied jusqu’ici.');
  const o = clone(r); o.pts[i] = legs[1].c[0]; o.legs[a] = legs[0]; o.legs[i] = legs[1];
  return o;
}
export function addPoint(r, p) { // coupe le tronçon touché, sans rien recalculer
  let best = null;
  r.legs.forEach((l, i) => { const q = nearest(l.c, p); if (!best || q.m < best.q.m) best = { q, i }; });
  const { q, i } = best, l = r.legs[i], s = cumul(l.c);
  if (q.at < 5 || q.at > s[s.length - 1] - 5) return null;
  const o = clone(r);
  o.pts.splice(i + 1, 0, q.p); o.legs.splice(i, 1, leg(slice(l.c, s, 0, q.at)), leg(slice(l.c, s, q.at, s[s.length - 1])));
  return o;
}
export async function removePoint(r, i, signal) {
  const n = r.pts.length;
  if (i === 0) throw new TraceError('Le départ ne se retire pas : déplace-le.');
  if (n <= 2) throw new TraceError('Il faut garder au moins un point en plus du départ.');
  const legs = await route([r.pts[i - 1], r.pts[(i + 1) % n]], signal);
  if (!legs) throw new TraceError('Aucun chemin à pied entre les points voisins.');
  const o = clone(r); o.pts.splice(i, 1); o.legs.splice(i - 1, 2, legs[0]);
  return o;
}

/* ---------- GPX ---------- */
const xml = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
// Un point tous les 10 m au plus : avec de longs vides entre deux virages, Komoot coupe en ligne droite ou change de rue.
export function dense(c, step = 10) {
  const o = [c[0]];
  for (let i = 1; i < c.length; i++) {
    const a = c[i - 1], b = c[i], n = Math.ceil(dist(a, b) / step);
    for (let k = 1; k < n; k++) o.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    o.push(b);
  }
  return o;
}
export function toGpx(c, name) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Marathon 27" xmlns="http://www.topografix.com/GPX/1/1">
<metadata><name>${xml(name)}</name><copyright author="OpenStreetMap contributors"><license>https://www.openstreetmap.org/copyright</license></copyright></metadata>
<trk><name>${xml(name)}</name><type>running</type><trkseg>
${dense(c).map(p => `<trkpt lat="${p[1].toFixed(6)}" lon="${p[0].toFixed(6)}"></trkpt>`).join('\n')}
</trkseg></trk>
</gpx>`;
}
export function parseGpx(text) {
  const bad = () => new TraceError('Ce fichier n’est pas un GPX lisible.');
  if (text.length > 15e6) throw new TraceError('Ce fichier est trop lourd.');
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length) throw bad();
  const kids = (e, t) => [...e.children].find(k => k.localName === t), textOf = e => ((e && e.textContent) || '').trim().slice(0, 60);
  const all = t => [...doc.getElementsByTagNameNS('*', t)], trks = all('trk'), meta = all('metadata')[0];
  // Fichier de plusieurs parcours : ils forment un groupe, du nom du fichier.
  const kind = t => textOf(kids(t, 'type'));
  if (trks.length > 1 && trks.every(t => ['boucle', 'boucle longue', 'aller-retour'].includes(kind(t)))) {
    const g = textOf(meta && kids(meta, 'name')).slice(0, 40) || 'Mes parcours';
    const many = trks.map((t, i) => ({ g: textOf(kids(t, 'src')).slice(0, 40) || g, name: textOf(kids(t, 'name')) || `Parcours ${i + 1}`, out: kind(t) === 'aller-retour', long: kind(t) === 'boucle longue', w: +(textOf(kids(t, 'cmt')).match(/^marche (\d{1,4}) m$/) || [])[1] || undefined, c: clean([...t.getElementsByTagNameNS('*', 'trkpt')]) })).filter(u => u.c.length > 1 && lineLen(u.c) >= 300);
    if (!many.length) throw bad();
    return many;
  }
  const list = all('trkpt').length ? all('trkpt') : all('rtept'), c = clean(list);
  if (c.length < 2 || lineLen(c) < 300) throw bad();
  const trk = all('trk')[0] || all('rte')[0];
  return [{ name: textOf(trk && kids(trk, 'name')).slice(0, 40), c }];
}
function clean(list) {
  const c = [];
  for (const e of list) {
    const p = [parseFloat(e.getAttribute('lon')), parseFloat(e.getAttribute('lat'))];
    if (!(Math.abs(p[0]) <= 180 && Math.abs(p[1]) <= 85)) continue;
    if (!c.length || dist(c[c.length - 1], p) >= 3) c.push(p);
  }
  if (c.length < 2) return c;
  // Boucle fermée : on simplifie par moitiés, une corde de longueur nulle n'a pas de sens.
  const h = c.length >> 1, k = h ? [...simplify(c.slice(0, h + 1), 3), ...simplify(c.slice(h), 3).slice(1)] : c;
  return k.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]);
}
// Referme un tracé qui ne revient pas au départ.
export async function closeLine(c, signal) {
  const a = c[c.length - 1], b = c[0], m = dist(a, b);
  if (m < 1) return { c, added: 0 };
  if (m < 80) return { c: [...c, b], added: 0 };
  const legs = await route([a, b], signal);
  if (!legs) throw new TraceError('Impossible de refermer ce tracé jusqu’au départ.');
  return { c: [...c, ...legs[0].c, b], added: legs[0].d + dist(a, legs[0].c[0]) };
}
