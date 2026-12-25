// Nile Therapy coverage zones. Pass your existing Supabase client as `sb`.
let cache;
export async function getZones(sb) {
  if (cache) return cache;
  const { data, error } = await sb.from('coverage_zones').select('*').order('sort');
  if (error) throw error;
  return (cache = data);
}

const el = (tag, text) => Object.assign(document.createElement(tag), { textContent: text ?? '' });
const byRegion = zones => zones.reduce((m, z) => ((m[z.region] ??= []).push(z), m), {});

// Map coverage page: zones grouped by region
export async function renderZones(sb, box) {
  box.replaceChildren();
  box.dir = 'rtl';
  for (const [region, list] of Object.entries(byRegion(await getZones(sb)))) {
    box.append(el('h3', `${region} (${list.length})`));
    for (const z of list) {
      const d = el('details');
      d.append(
        el('summary', `${z.code} · ${z.name}${z.independent ? ' (مستقل)' : ''}`),
        el('p', z.areas),
        el('p', `${z.min_minutes}–${z.max_minutes} دقيقة · الربط: ${z.links.join('، ') || 'لا يوجد'}`),
        el('p', z.notes)
      );
      box.append(d);
    }
  }
}

// Assign form: the area dropdown
export async function zoneSelect(sb, selected = '') {
  const s = el('select');
  s.name = 'zone_code';
  s.required = true;
  s.append(new Option('اختر المنطقة', ''));
  for (const [region, list] of Object.entries(byRegion(await getZones(sb)))) {
    const g = el('optgroup');
    g.label = region;
    for (const z of list) g.append(new Option(`${z.code} · ${z.name} — ${z.areas}`, z.code));
    s.append(g);
  }
  s.value = selected || '';
  return s;
}

// Map shapes as GeoJSON (works with Leaflet L.geoJSON and MapLibre sources)
export async function zonesGeoJSON(sb) {
  return {
    type: 'FeatureCollection',
    features: (await getZones(sb)).filter(z => z.shape).map(z => ({
      type: 'Feature',
      properties: { code: z.code, name: z.name, region: z.region },
      geometry: { type: 'MultiPolygon', coordinates: z.shape },
    })),
  };
}
