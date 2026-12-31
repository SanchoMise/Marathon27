// Écran « Tracer ma séance » : réglages, carte, propositions, édition, export GPX. Chargé seulement quand on l'ouvre.
import * as E from '/trace-engine.js';

const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const fr = (n, d = 1) => n.toFixed(d).replace('.', ',');
const fmtPace = s => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const fmtMin = m => { m = Math.round(m); return m >= 60 ? `${Math.floor(m / 60)}h${String(m % 60).padStart(2, '0')}` : `${m} min`; };
const COLORS = ['#C2410C', '#2C55E0', '#7F57D3'];

// Tracés habituels et dernier départ : gardés sur ce téléphone seulement, jamais dans la synchro ni dans le lien de partage.
const USUAL = 'marathon27:traces', START = 'marathon27:depart';
const read = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) || d; } catch (e) { return d; } };
const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
// Marche de fin : la course s'arrête 2 à 3 min à pied avant le départ. Distance, durée et GPX ne comptent que la course.
const WALK = 'marathon27:marche', WALK_M = 210;
const okPt = p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite);
const loadUsual = () => { const l = read(USUAL, []); return Array.isArray(l) ? l.filter(u => u && u.name && Array.isArray(u.c) && u.c.length > 1 && u.c.every(okPt)) : []; };

let loaded;
function assets() {
  const css = href => new Promise((ok, no) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = href; l.onload = ok; l.onerror = no; document.head.append(l); });
  const js = src => new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.append(s); });
  loaded = loaded || Promise.all([css('/vendor/leaflet/leaflet.css').then(() => css('/trace.css')), js('/vendor/leaflet/leaflet.js')]).catch(e => { loaded = null; throw e; });
  return loaded;
}

let root = null, map, layer, S, job = null;
const $ = s => root && root.querySelector(s);
const ll = p => [p[1], p[0]];

// session : { id, title, date, km, min, pace (s/km), quality }
export async function openTrace(session) {
  await assets();
  close();
  const start = read(START, null), usual = loadUsual();
  S = { s: session, step: 'setup', km: session.km, pace: session.pace, start: okPt(start) ? start : null, startLabel: okPt(start) ? 'Dernier départ utilisé' : '', usual, walk: read(WALK, { on: true }).on, map: false, off: new Set(), offG: new Set(), found: [], sel: 0, r: null, hist: [], note: '' };
  root = document.createElement('div');
  root.className = 'trace'; root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-labelledby', 'tr-t');
  root.innerHTML = `<header class="tr-head"><div><h2 id="tr-t" tabindex="-1">Tracer ma séance</h2><p>${esc(session.title)}</p></div><button type="button" class="tr-x" data-t="close" aria-label="Fermer">✕</button></header>
    <div id="tr-map" aria-label="Carte"></div><div class="tr-body"><p id="tr-msg" role="status"></p><div id="tr-panel"></div></div>`;
  document.body.append(root);
  document.querySelectorAll('#app, #nav').forEach(e => { e.inert = true; });
  document.documentElement.classList.add('tr-open');
  root.addEventListener('click', onClick); root.addEventListener('submit', onSubmit); root.addEventListener('change', onChange);
  root.addEventListener('focusin', e => { if (e.target.matches('.flds input')) setTimeout(() => e.target.select(), 0); });
  document.addEventListener('keydown', onKey);
  map = L.map($('#tr-map'), { zoomControl: false }).setView([46.6, 2.4], 5);
  L.control.zoom({ position: 'topright', zoomInTitle: 'Agrandir', zoomOutTitle: 'Réduire' }).addTo(map);
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap contributors</a> · Itinéraires <a href="https://routing.openstreetmap.de/about.html" target="_blank" rel="noopener">FOSSGIS</a> · <a href="https://www.openstreetmap.org/fixthemap" target="_blank" rel="noopener">Corriger la carte</a>' }).addTo(map);
  layer = L.layerGroup().addTo(map);
  if (window.ResizeObserver) { const m = map, ro = new ResizeObserver(() => { if (map === m && root) m.invalidateSize({ pan: false }); }); ro.observe($('#tr-map')); }
  map.on('click', e => { if (S.step === 'setup' && !job) setStart([e.latlng.lng, e.latlng.lat], 'Point choisi sur la carte'); });
  paint(true);
  $('#tr-t').focus();
}
function close() {
  if (!root) return;
  stop(); map.remove(); root.remove(); root = null;
  document.removeEventListener('keydown', onKey);
  document.querySelectorAll('#app, #nav').forEach(e => { e.inert = false; });
  document.documentElement.classList.remove('tr-open');
}
const onKey = e => { if (e.key === 'Escape') leave(); };
function leave() { if (S.hist.length && !confirm('Fermer et perdre ce tracé modifié ?')) return; close(); }
const stop = () => { if (job) { job.abort(); job = null; } };
const say = (t, err) => { const m = $('#tr-msg'); if (m) { m.textContent = t || ''; m.className = err ? 'err' : ''; } };
// Une seule tâche réseau à la fois ; fermer l'écran ou « Arrêter » l'interrompt.
async function run(fn) {
  if (job) return;
  const me = job = new AbortController();
  root.classList.add('busy');
  try { await fn(me.signal); }
  catch (e) { if (job === me && e.name !== 'AbortError') { if (!(e instanceof E.TraceError)) console.error(e); say(e instanceof E.TraceError ? e.message : 'Un problème est survenu. Réessaie.', true); } }
  finally { if (job === me) job = null; if (root && !job) root.classList.remove('busy'); }
}

/* ---------- Affichage ---------- */
// Dans les réglages, la carte reste masquée tant qu'on ne place pas un départ dessus.
const mapOn = () => S.step !== 'setup' || S.map;
function paint(fit) {
  root.dataset.step = S.step; root.classList.toggle('nomap', !mapOn());
  $('#tr-panel').innerHTML = { setup, list, edit }[S.step]();
  map.invalidateSize();
  draw(fit);
}
const field = (n, label, v, mode) => `<label class="fld"><span>${label}</span><input name="${n}" inputmode="${mode}" autocomplete="off" value="${v}"></label>`;
function setup() {
  return `<div class="flds">${field('km', 'Distance (km)', fr(S.km), 'decimal')}${field('min', 'Durée (min)', Math.round(S.km * S.pace / 60), 'text')}${field('pace', 'Allure (/km)', fmtPace(S.pace), 'text')}</div>
    ${S.s.quality ? '<p class="small muted">Séance fractionnée : distance totale estimée, échauffement et retour au calme compris. Tu peux la changer.</p>' : ''}
    <label class="tr-walk"><input type="checkbox" id="tr-walk" ${S.walk ? 'checked' : ''}><span><b>Finir en marchant</b><br><small class="muted">La course s’arrête quelques minutes à pied avant le départ.</small></span></label>
    <h3 class="sh-h">Départ</h3>
    <p class="tr-start">${S.start ? esc(S.startLabel) : S.usual.length ? 'Celui de tes tracés habituels, ou choisis un point.' : 'Choisis ton départ.'}</p>
    <div class="tr-row"><button type="button" class="btn line small" data-t="locate">Ma position</button><button type="button" class="btn line small" data-t="map" aria-expanded="${S.map}" aria-controls="tr-map">${S.map ? 'Masquer la carte' : 'Choisir sur la carte'}</button>${S.start && S.usual.length ? '<button type="button" class="btn line small" data-t="nostart">Départ habituel</button>' : ''}</div>
    <form id="tr-addr" class="tr-addr"><label class="fld"><span>Adresse</span><input name="q" autocomplete="street-address" enterkeyhint="search" placeholder="12 rue…, ville"></label><button class="btn line small">Chercher</button></form><div id="tr-hits"></div>
    <h3 class="sh-h">Tracés habituels</h3>
    ${S.usual.length ? `<p class="small muted">Utilisés en priorité, selon la distance de la séance.</p>${groups().map(g => { const l = S.usual.filter(u => u.g === g && !u.out).map(u => (E.lineLen(u.c) - walkM(u)) / 1000); return `<div class="tr-usual"><label><input type="checkbox" data-g="${esc(g)}" ${S.offG.has(g) ? '' : 'checked'}><span><b>${esc(g)}</b> · ${l.length ? `${l.length} boucles de ${fr(Math.min(...l))} à ${fr(Math.max(...l))} km` : 'aller-retour'}</span></label><button type="button" class="mini" data-t="delg" data-g="${esc(g)}" aria-label="Supprimer ${esc(g)}">Supprimer</button></div>`; }).join('')}${S.usual.map((u, i) => u.g ? '' : `<div class="tr-usual"><label><input type="checkbox" data-u="${i}" ${S.off.has(i) ? '' : 'checked'}><span><b>${esc(u.name)}</b> · ${fr((E.lineLen(u.c) - walkM()) / 1000)} km</span></label><button type="button" class="mini" data-t="del" data-i="${i}" aria-label="Supprimer ${esc(u.name)}">Supprimer</button></div>`).join('')}` : '<p class="small muted">Aucun pour l’instant. Un parcours te plaît ? Garde-le depuis l’écran « Modifier ».</p>'}
    <label class="btn line small tr-file">Importer un GPX<input type="file" id="tr-gpx"></label>
    <div class="tr-go"><button type="button" class="btn block" data-t="search">Proposer 3 parcours</button></div>`;
}
const groups = () => [...new Set(S.usual.map(u => u.g).filter(Boolean))];
const active = () => S.usual.filter((u, i) => (u.g ? !S.offG.has(u.g) : !S.off.has(i)));
const walkM = u => (S.walk ? (u && u.w) || WALK_M : 0); // un parcours importé peut fixer sa propre marche
const runLine = r => E.splitEnd(E.coords(r), walkM(r));
const runKm = r => E.lineLen(runLine(r)[0]) / 1000;
const fmtWalk = m => `environ ${Math.max(1, Math.round(m / 83))} min`;
const major = x => (x.major == null ? 'grands axes non vérifiés' : `grands axes : ${Math.round(x.major * 100)} %`);
function list() {
  return `<div class="tr-cards">${S.found.map((x, i) => `<button type="button" class="tr-card" data-t="pick" data-i="${i}" aria-pressed="${i === S.sel}" style="--c:${COLORS[i]}"><i aria-hidden="true"></i><span><b>${fr(runKm(x.r))} km · ${fmtMin(runKm(x.r) * S.pace / 60)}</b>
      <small>${x.usual ? [esc(x.usual), x.how].filter(Boolean).join(', ') : 'Boucle nouvelle'}${x.mine ? '' : ` · ${major(x)}`}${x.away > 100 ? ` · passe à ${Math.round(x.away / 50) * 50} m de ton départ` : ''}</small></span></button>`).join('')}</div>
    <p class="small muted">${S.note}</p>
    <div class="tr-go"><button type="button" class="btn block" data-t="edit">Choisir ce parcours</button><div class="tr-row"><button type="button" class="btn line small" data-t="fresh">Autres boucles</button><button type="button" class="btn line small" data-t="setup">Réglages</button></div></div>`;
}
function edit() {
  const km = runKm(S.r), gap = (km * S.pace) / (S.s.km * S.s.pace) - 1, over = E.overlap(E.coords(S.r));
  return `<div class="tr-stats"><p><b>${fr(km, 2)}</b> km</p><p><b>${fmtMin(km * S.pace / 60)}</b> à ${fmtPace(S.pace)}/km</p></div>
    ${runLine(S.r)[1] ? `<p class="small muted">Puis ${Math.round(walkM(S.r) / 10) * 10} m de marche jusqu’au départ (${fmtWalk(walkM(S.r))}), non comptés ni envoyés à Komoot.</p>` : ''}
    ${gap > .1 ? `<p class="tr-warn">Plus long que la séance prévue (+${Math.round(gap * 100)} %). Raccourcis-le pour ménager tes genoux.</p>` : ''}
    ${S.hist.length && over > .08 ? '<p class="small muted">Ce parcours repasse en partie au même endroit.</p>' : ''}
    <p class="small muted">Glisse un point pour le déplacer. Touche le tracé pour en ajouter un, touche un point pour le retirer.</p>
    <div class="tr-row"><button type="button" class="btn line small" data-t="undo" ${S.hist.length ? '' : 'disabled'}>Annuler</button><button type="button" class="btn line small" data-t="back">Autres propositions</button></div>
    <div class="tr-go"><button type="button" class="btn block" data-t="share">Envoyer vers Komoot</button><div class="tr-row"><button type="button" class="btn line small" data-t="keep">Garder comme tracé habituel</button><button type="button" class="btn line small" data-t="download">Télécharger le GPX</button></div></div>
    <div id="tr-help" hidden><h3 class="sh-h">Dans Komoot</h3><ol><li>Dans la feuille de partage, choisis « Enregistrer dans Fichiers ».</li><li>Ouvre Komoot, puis importe le fichier depuis tes itinéraires enregistrés.</li><li>Choisis la course à pied, puis « Enregistrer ».</li></ol></div>`;
}
const icon = (cls, txt = '') => L.divIcon({ className: `tr-pin ${cls}`, html: `<span>${txt}</span>`, iconSize: [44, 44], iconAnchor: [22, 22] });
function line(c, color, w, on) {
  const p = c.map(ll), out = [L.polyline(p, { color: '#fff', weight: w + 4, opacity: on ? .95 : .5, interactive: false }), L.polyline(p, { color, weight: w, opacity: on ? 1 : .55, interactive: false })];
  out.forEach(o => o.addTo(layer)); return out[1];
}
function route(r, color, w, on) { // la course en trait plein, la marche de fin en pointillé
  const [run, walk] = runLine(r);
  if (walk && on) L.polyline(walk.map(ll), { color, weight: 4, dashArray: '1 8', interactive: false }).addTo(layer);
  const l = line(run, color, w, on);
  if (walk && on) L.circleMarker(ll(walk[0]), { radius: 7, color: '#fff', weight: 3, fillColor: color, fillOpacity: 1, interactive: false }).addTo(layer);
  return l;
}
function draw(fit) {
  if (!mapOn()) return; // carte masquée : taille nulle, impossible à cadrer
  layer.clearLayers();
  let b = null; const ext = l => { b = b ? b.extend(l.getBounds()) : L.latLngBounds(l.getBounds().getSouthWest(), l.getBounds().getNorthEast()); };
  if (S.step === 'setup') {
    active().forEach(u => ext(line(u.c, '#46527F', 4, true)));
    if (S.start) {
      const m = L.marker(ll(S.start), { icon: icon('start', 'D'), draggable: true, title: 'Départ', alt: 'Départ' }).addTo(layer);
      m.on('dragend', () => { const q = m.getLatLng(); setStart([q.lng, q.lat], 'Point choisi sur la carte'); });
      if (fit) return void map.setView(ll(S.start), 14);
    }
  } else if (S.step === 'list') {
    S.found.map((x, i) => i).sort((p, q) => (p === S.sel) - (q === S.sel)).forEach(i => ext(route(S.found[i].r, COLORS[i], i === S.sel ? 6 : 4, i === S.sel)));
    L.marker(ll(S.found[S.sel].r.pts[0]), { icon: icon('start', 'D'), interactive: false, keyboard: false }).addTo(layer);
  } else {
    const c = E.coords(S.r);
    ext(route(S.r, COLORS[0], 6, true));
    L.polyline(c.map(ll), { weight: 34, opacity: 0, bubblingMouseEvents: false }).addTo(layer).on('click', e => { if (job) return; const r = E.addPoint(S.r, [e.latlng.lng, e.latlng.lat]); if (r) { change(r); say('Point ajouté : glisse-le où tu veux.'); } });
    S.r.pts.forEach((p, i) => {
      const m = L.marker(ll(p), { icon: icon(i ? 'via' : 'start', i ? '' : 'D'), draggable: true, title: i ? `Point ${i}` : 'Départ', alt: i ? `Point ${i}, toucher pour retirer` : 'Départ', zIndexOffset: i ? 0 : 500 }).addTo(layer);
      m.on('dragend', () => { const q = m.getLatLng(); recalc(sig => E.movePoint(S.r, i, [q.lng, q.lat], sig)); });
      m.on('click', () => recalc(sig => E.removePoint(S.r, i, sig)));
    });
  }
  if (fit && b) map.fitBounds(b, { padding: [36, 36], animate: false });
}

/* ---------- Actions ---------- */
function setStart(p, label) { S.start = p; S.startLabel = label; write(START, p.map(x => +x.toFixed(5))); say(''); paint(false); }
function change(r) { S.hist.push(S.r); S.r = r; paint(false); }
async function recalc(fn) {
  if (job) { draw(); return; }
  say('Je recalcule…');
  await run(async sig => { const r = await fn(sig); if (S.step !== 'edit') return; change(r); say(''); });
  if (root && S.step === 'edit') draw(); // en cas d'échec, le point revient à sa place
}
const file = () => new File([E.toGpx(runLine(S.r)[0], `Marathon 27 · ${fr(runKm(S.r))} km`)], `marathon27-${S.s.date}-${(runKm(S.r)).toFixed(1).replace('.', '-')}km.gpx`, { type: 'application/gpx+xml' });
function shareable() { // l'iPhone peut refuser un type et en accepter un autre
  const f = file();
  for (const type of [f.type, 'application/xml', 'text/xml', 'application/octet-stream', 'text/plain']) { const g = new File([f], f.name, { type }); try { if (navigator.share && navigator.canShare && navigator.canShare({ files: [g] })) return g; } catch (e) { /* type suivant */ } }
  return null;
}
function download() {
  const f = file(), url = URL.createObjectURL(f), a = document.createElement('a');
  a.href = url; a.download = f.name; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  say('Fichier GPX téléchargé.');
}
function summary({ list: l, why, checked }) {
  const t = [];
  if (l.length < 3) {
    const w = [why.none && `${why.none} repassaient au même endroit ou s’écartaient trop de la distance`, why.major && `${why.major} longeaient trop de grands axes`].filter(Boolean).join(', ');
    t.push(`Seulement ${l.length} parcours retenu${l.length > 1 ? 's' : ''}${w ? ` : parmi les autres essais, ${w}` : ''}.`);
  }
  if (!checked) t.push('Les grands axes n’ont pas pu être vérifiés : regarde bien la carte.');
  else if (l.some(x => x.major > E.CALM)) t.push('Au-delà de 20 %, un parcours longe souvent de grands axes, en général sur le trottoir.');
  return t.join(' ');
}
const ACT = {
  close: leave,
  stop() { stop(); root.classList.remove('busy'); say('Recherche arrêtée.'); paint(false); },
  locate() {
    if (!navigator.geolocation) return say('La position n’est pas disponible ici.', true);
    say('Je cherche ta position…');
    navigator.geolocation.getCurrentPosition(
      g => { if (!root || S.step !== 'setup') return; S.map = true; setStart([g.coords.longitude, g.coords.latitude], 'Ma position'); map.setView(ll(S.start), 15); },
      e => say(e.code === 1 ? 'Position refusée. Autorise-la dans les réglages, ou utilise une adresse.' : 'Position introuvable. Utilise une adresse ou choisis-le sur la carte.', true),
      { enableHighAccuracy: true, timeout: 12000, maximumAge: 60000 });
  },
  map() { S.map = !S.map; say(S.map ? 'Touche la carte pour placer ton départ.' : ''); paint(true); $('[data-t=map]').focus(); },
  nostart() { S.start = null; S.map = false; say(''); try { localStorage.removeItem(START); } catch (e) { /* ignoré */ } paint(true); },
  hit(el) { const h = S.hits[+el.dataset.i]; S.map = true; setStart(h.p, h.label); map.setView(ll(h.p), 15); },
  del(el) { const i = +el.dataset.i; if (!confirm(`Supprimer « ${S.usual[i].name} » ?`)) return; S.usual.splice(i, 1); S.off.clear(); write(USUAL, S.usual); paint(false); },
  delg(el) { const g = el.dataset.g; if (!confirm(`Supprimer tous les parcours « ${g} » ?`)) return; S.usual = S.usual.filter(u => u.g !== g); S.off.clear(); write(USUAL, S.usual); paint(false); },
  fresh() { ACT.search(null, true); },
  search(el, fresh) {
    const all = active(), own = fresh ? [] : E.ready({ start: S.start, km: S.km, walk: walkM, usual: all, quality: S.s.quality, long: S.s.long });
    if (own.length) { stop(); S.found = own; S.sel = 0; S.note = ''; S.step = 'list'; say(''); return paint(true); }
    const usual = fresh ? all.filter(u => !u.g) : all, start = S.start || (fresh && all.length ? all[0].c[0] : null);
    if (!start && !usual.length) return say('Choisis d’abord un départ : ta position, une adresse ou un point sur la carte.', true);
    run(async sig => {
      $('#tr-panel').innerHTML = '<p class="small muted">Entre 5 et 40 secondes : le service gratuit accepte une demande par seconde.</p><div class="tr-go"><button type="button" class="btn line block" data-t="stop">Arrêter</button></div>';
      let res;
      try { res = await E.search({ start, km: S.km + walkM() / 1000, usual, onStep: say, signal: sig }); } catch (e) { if (root && !sig.aborted) { S.step = 'setup'; paint(false); } throw e; }
      if (!root || sig.aborted) return;
      if (!res.list.length) { S.step = 'setup'; paint(false); say('Aucune boucle correcte ici. Change un peu la distance ou le départ.', true); return; }
      S.found = res.list; S.sel = 0; S.note = summary(res); S.step = 'list'; say(''); paint(true);
    });
  },
  pick(el) { S.sel = +el.dataset.i; paint(false); const b = $(`.tr-card[data-i="${S.sel}"]`); if (b) b.focus(); },
  setup() { S.step = 'setup'; S.map = false; say(''); paint(true); },
  edit() { S.r = S.found[S.sel].r; S.hist = []; S.step = 'edit'; say(''); paint(true); },
  back() { if (S.hist.length && !confirm('Abandonner tes modifications ?')) return; S.hist = []; S.step = 'list'; say(''); paint(true); },
  undo() { if (job || !S.hist.length) return; S.r = S.hist.pop(); say(''); paint(false); },
  keep() {
    const name = (prompt('Nom de ce tracé habituel', `Boucle de ${fr(runKm(S.r))} km`) || '').trim().slice(0, 40);
    if (name) addUsual(name, E.coords(S.r), S.r.w);
  },
  download() { download(); $('#tr-help').hidden = false; },
  async share() {
    const f = shareable(); $('#tr-help').hidden = false;
    if (!f) return download();
    try { await navigator.share({ files: [f] }); say('Fichier prêt : importe-le dans Komoot.'); }
    catch (e) { say(e.name === 'AbortError' ? '' : 'Le partage a échoué. Utilise « Télécharger le GPX ».', e.name !== 'AbortError'); }
  },
};
function addGroup(l) { // réimporter un groupe remplace l'ancien
  const gs = new Set(l.map(u => u.g)), next = [...S.usual.filter(u => !gs.has(u.g)), ...l.slice(0, 60)];
  if (!write(USUAL, next)) { say('Impossible de l’enregistrer sur ce téléphone.', true); return; }
  S.usual = next; S.off.clear(); gs.forEach(g => S.offG.delete(g)); paint(true); say(`${[...gs].join(', ')} : ${Math.min(l.length, 60)} parcours gardés sur ce téléphone.`);
}
function addUsual(name, c, w) {
  if (S.usual.filter(u => !u.g).length >= 20) { say('20 tracés habituels au maximum : supprimes-en un.', true); return false; }
  const next = [...S.usual, { name, w, c: c.map(p => [+p[0].toFixed(5), +p[1].toFixed(5)]) }];
  if (!write(USUAL, next)) { say('Impossible de l’enregistrer sur ce téléphone.', true); return false; }
  S.usual = next; say(`« ${name} » est gardé sur ce téléphone.`); return true;
}
function onClick(e) {
  const el = e.target.closest('[data-t]'); if (!el) return;
  if (job && !['close', 'stop'].includes(el.dataset.t)) return;
  ACT[el.dataset.t](el);
}
function onSubmit(e) {
  e.preventDefault();
  if (e.target.id !== 'tr-addr') return;
  const q = e.target.elements.q.value; if (q.trim().length < 3) return;
  say('Je cherche l’adresse…');
  run(async sig => {
    S.hits = await E.geocode(q, sig); if (!root) return;
    say(S.hits.length ? '' : 'Adresse introuvable en France. Place le départ sur la carte.', true);
    $('#tr-hits').innerHTML = S.hits.map((h, i) => `<button type="button" class="tr-hit" data-t="hit" data-i="${i}">${esc(h.label)}</button>`).join('');
  });
}
function onChange(e) {
  const t = e.target;
  if (t.id === 'tr-walk') { S.walk = t.checked; write(WALK, { on: S.walk }); return paint(false); }
  if (t.dataset.g !== undefined) { t.checked ? S.offG.delete(t.dataset.g) : S.offG.add(t.dataset.g); return draw(true); }
  if (t.dataset.u !== undefined) { t.checked ? S.off.delete(+t.dataset.u) : S.off.add(+t.dataset.u); return draw(true); }
  if (t.id === 'tr-gpx') {
    const f = t.files[0]; if (!f) return;
    return void run(async sig => {
      const l = E.parseGpx(await f.text()), g = l[0]; if (g.g) return void addGroup(l);
      const k = await E.closeLine(g.c, sig); if (!root) return;
      if (addUsual(g.name || f.name.replace(/\.gpx$/i, '').slice(0, 40) || 'Tracé', k.c)) { paint(false); draw(true); if (k.added) say(`Tracé ajouté, avec ${Math.round(k.added)} m pour revenir au départ.`); }
    });
  }
  // Distance, durée, allure : deux valeurs donnent la troisième.
  const v = t.value.trim().replace(',', '.');
  if (t.name === 'km') { const n = Number(v); if (n >= 1 && n <= 45) S.km = n; else say('Distance entre 1 et 45 km.', true); }
  if (t.name === 'min') { const h = v.match(/^(\d+)\s*h\s*(\d*)$/i), n = h ? +h[1] * 60 + +(h[2] || 0) : Number(v), km = n * 60 / S.pace; if (km >= 1 && km <= 45) S.km = km; else say('Cette durée donne une distance hors limites (1 à 45 km).', true); }
  if (t.name === 'pace') { const m = v.match(/^(\d{1,2})[:.h'](\d{2})$/) || v.match(/^(\d{1,2})()$/), p = m ? +m[1] * 60 + +(m[2] || 0) : 0; if (p >= 180 && p <= 900) { const min = S.km * S.pace; S.pace = p; S.km = Math.max(1, Math.min(45, min / p)); } else say('Allure entre 3:00 et 15:00 au km.', true); }
  if (['km', 'min', 'pace'].includes(t.name)) { const f = n => $(`input[name=${n}]`); f('km').value = fr(S.km); f('min').value = Math.round(S.km * S.pace / 60); f('pace').value = fmtPace(S.pace); }
}
