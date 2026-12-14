// Public booking form on niletherapy.org -> a patient request in the portal (source 'website').
// No login. Protection: strict validation and length limits, a honeypot field, a per-IP rate limit
// (only a salted hash of the IP is stored), a Cloudflare Turnstile bot check once TURNSTILE_SECRET_KEY is set, the same phone can't book twice within 10 minutes or more than 3 times a day,
// and a site-wide hourly ceiling. With a map pin (from the map, a pasted link, a Google short link, or a place found from the typed area), the request is auto-assigned like
// any other; without one, or during an unusual burst of bookings, it goes to the founders.
import { admin, HttpError, serve, str } from '../_shared/common.ts';

const GOVERNORATES = ['Cairo', 'Giza', 'Alexandria', 'Qalyubia', 'Sharqia', 'Dakahlia', 'Gharbia', 'Monufia', 'Beheira', 'Kafr El Sheikh', 'Damietta',
  'Port Said', 'Ismailia', 'Suez', 'Fayoum', 'Beni Suef', 'Minya', 'Assiut', 'Sohag', 'Qena', 'Luxor', 'Aswan', 'Red Sea', 'New Valley', 'Matrouh',
  'North Sinai', 'South Sinai'];
// Every website booking is the first visit: home assessment + first session, about 90 minutes (2026-12-04). The key is the case type.
const SERVICES: Record<string, number> = { '': 90, 'home-assessment': 90, orthopedic: 90, neuro: 90, other: 90 };
// "Book with this doctor" on a founder's profile page. These requests go to the founders (not auto-assigned by area).
const FOUNDER_NAMES: Record<string, string> = { mostafa: 'Dr. Mostafa Ismail', abdelrahman: 'Dr. Abdelrahman Sameh', ahmed: 'Dr. Ahmed Nader' };
const SLOTS = ['any', 'morning', 'afternoon', 'evening'];
const PER_IP_PER_HOUR = 5;
const PHONE_PER_DAY = 3;
const BURST_PER_HOUR = 15;  // more website bookings than this in an hour: stop auto-booking visits, send them to the founders
const MAX_PER_HOUR = 60;    // hard ceiling for the whole site
// Cloudflare Turnstile (bot check). Enforced only once the secret exists, so set the site key on the website FIRST.
const TURNSTILE_SECRET = Deno.env.get("TURNSTILE_SECRET_KEY") ?? "";

const MSG = {
  en: { name: 'Enter your full name.', phone: 'Enter a valid Egyptian mobile number.', gov: 'Choose your governorate.', addr: 'Enter your address or area.',
    date: 'Choose a day within the next 3 months.', consent: 'Please agree so we can contact you.', link: 'The map link must start with https://',
    many: 'Too many requests. Please try again later or message us on WhatsApp.', email: 'That email address does not look right (or leave it empty).',
    bot: "We couldn't confirm you're not a robot. Refresh the page and try again." },
  ar: { name: 'اكتب الاسم بالكامل.', phone: 'اكتب رقم موبايل مصري صحيح.', gov: 'اختر المحافظة.', addr: 'اكتب العنوان أو المنطقة.',
    date: 'اختر يوماً خلال الأشهر الثلاثة القادمة.', consent: 'يجب الموافقة لنتمكن من التواصل معك.', link: 'رابط الموقع يجب أن يبدأ بـ https://',
    many: 'طلبات كثيرة. حاول لاحقاً أو راسلنا على واتساب.', email: 'البريد الإلكتروني غير صحيح (أو اتركه فارغاً).',
    bot: 'تعذّر التحقق أنك لست روبوتاً. حدّث الصفحة وحاول مرة أخرى.' },
};

const cairoToday = () => new Date(Date.now() + 2 * 3600e3).toISOString().slice(0, 10); // Egypt is UTC+2 (UTC+3 in summer; a day's slack is fine)
const addDays = (d: string, n: number) => new Date(Date.parse(d + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const inEgypt = (lat: number, lng: number) => lat >= 21 && lat <= 32.5 && lng >= 24 && lng <= 37.5;

/** Egyptian mobile -> 01xxxxxxxxx, or null. */
function cleanPhone(v: string): string | null {
  let d = v.replace(/[\s\-()]/g, '').replace(/^\+/, '');
  if (d.startsWith('0020')) d = d.slice(4); else if (d.startsWith('20')) d = d.slice(2);
  if (/^1[0125]\d{8}$/.test(d)) d = '0' + d;
  return /^01[0125]\d{8}$/.test(d) ? d : null;
}
/** Coordinates from a maps link (…!3dlat!4dlng = the place itself, ?q=lat,lng, @lat,lng = the map's middle). Short links have none. */
export function coordsFromLink(link: string): [number, number] | null {
  let u = link; try { u = decodeURIComponent(link); } catch { /* keep as is */ }
  const num = '(-?\\d{1,3}(?:\\.\\d+)?)';
  const m = u.match(new RegExp(`!3d${num}!4d${num}`)) || u.match(new RegExp(`[?&](?:q|query|ll|destination|daddr|center)=(?:loc:)?${num},\\s*\\+?${num}`))
    || u.match(new RegExp(`/search/${num},\\s*\\+?${num}`)) || u.match(new RegExp(`@${num},${num}`));
  if (!m) return null;
  const lat = +m[1], lng = +m[2];
  return inEgypt(lat, lng) ? [lat, lng] : null;
}
// Google's short share links (maps.app.goo.gl/…, goo.gl/maps/…) hold no coordinates: they redirect to the full link, which does.
const SHORT_HOSTS = new Set(['maps.app.goo.gl', 'goo.gl', 'g.co']);
const GOOGLE_HOST = /^(?:www\.|maps\.)?google\.[a-z.]{2,8}$|^consent\.google\.[a-z.]{2,8}$/;
/** Follow a Google short link (at most 4 hops, Google hosts only, 4 s each) and read the coordinates on the way. */
export async function coordsFromShortLink(link: string): Promise<[number, number] | null> {
  let url: URL; try { url = new URL(link); } catch { return null; }
  if (!SHORT_HOSTS.has(url.hostname)) return null;
  for (let hop = 0; hop < 4; hop++) {
    let r: Response;
    try { r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(4000), headers: { 'User-Agent': 'Mozilla/5.0 (NileTherapy booking)' } }); }
    catch { return null; }
    const loc = r.headers.get('location');
    await r.body?.cancel();
    if (!loc || r.status < 300 || r.status >= 400) return null;
    let next: URL; try { next = new URL(loc, url); } catch { return null; }
    if (next.protocol !== 'https:' || !(SHORT_HOSTS.has(next.hostname) || GOOGLE_HOST.test(next.hostname))) return null;
    // Outside Egypt Google may first send the server to a cookie page; the real link is its "continue" value.
    const cont = next.hostname.startsWith('consent.') ? next.searchParams.get('continue') : null;
    const c = coordsFromLink(cont ?? next.href);
    if (c) return c;
    if (cont) { try { next = new URL(cont); } catch { return null; } if (!GOOGLE_HOST.test(next.hostname)) return null; }
    url = next;
  }
  return null;
}
const AREA_TYPES = new Set(['suburb', 'quarter', 'neighbourhood', 'city_district', 'district', 'borough', 'city', 'town', 'village', 'hamlet', 'residential']);
// How OpenStreetMap spells the governorates we cover (its English names differ, e.g. Giza is "Aj Jiza").
const GOV_ALIASES: Record<string, string[]> = {
  Cairo: ['cairo', 'al qahirah'], Giza: ['giza', 'jiza', 'gizeh'], Qalyubia: ['qalyubia', 'qalyubiyah', 'qalyubiyya', 'kalyubia'],
  Sharqia: ['sharqia', 'sharqiyah', 'sharkia'], Alexandria: ['alexandria', 'iskandariyah'],
};
/** No pin and no link: look the typed area up on OpenStreetMap (Nominatim), e.g. "nasr city" in Cairo. Only the address text
 * and governorate are sent (no name or phone). Accepted only if the place is inside the governorate the patient chose,
 * so a vague or wrong address isn't auto-booked far away; anything else goes to the founders as before. */
async function coordsFromAddress(address: string, governorate: string): Promise<[number, number] | null> {
  try {
    const q = new URLSearchParams({ q: `${address}, ${governorate}, Egypt`, format: 'jsonv2', countrycodes: 'eg', addressdetails: '1', limit: '5', 'accept-language': 'en' });
    // Nominatim's usage policy asks for a User-Agent that names the application and a way to reach it.
    const r = await fetch('https://nominatim.openstreetmap.org/search?' + q, { headers: { 'User-Agent': 'NileTherapyBooking/1.0 (+https://niletherapy.org)' }, signal: AbortSignal.timeout(6000) });
    if (!r.ok) { console.warn('geocode http', r.status); return null; }
    const list = await r.json() as { lat: string; lon: string; name?: string; addresstype?: string; address?: Record<string, string> }[];
    const names = GOV_ALIASES[governorate] ?? [governorate.toLowerCase()];
    for (const x of list) {
      // Only real areas (a district, suburb, town…), never a shop or hotel that happens to share the words, and never just the
      // governorate's own city ("Cairo" lands on downtown and would auto-book the wrong doctor). Those go to the founders.
      if (!AREA_TYPES.has(x.addresstype ?? '')) continue;
      if (names.some(n => (x.name ?? '').toLowerCase().includes(n))) continue;
      const where = [x.address?.state, x.address?.city, x.address?.county].filter(Boolean).join(' ').toLowerCase();
      const lat = +x.lat, lng = +x.lon;
      if (names.some(n => where.includes(n)) && inEgypt(lat, lng)) return [lat, lng];
    }
  } catch (e) { console.warn('geocode failed', e); }
  return null;
}
async function sha256(s: string) {
  const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return Array.from(new Uint8Array(b), x => x.toString(16).padStart(2, '0')).join('');
}

/** Cloudflare Turnstile: the token from the widget must be valid (single use, 5 minutes). If Cloudflare itself can't be
 * reached, let the booking through: the rate limits below still apply, and a real patient isn't turned away. */
async function checkTurnstile(token: string, ip: string, msg: string) {
  if (!token) throw new HttpError(400, msg);
  let res: Record<string, unknown>;
  try {
    const f = new FormData();
    f.append('secret', TURNSTILE_SECRET); f.append('response', token); if (ip !== 'unknown') f.append('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: f, signal: AbortSignal.timeout(8000) });
    res = await r.json();
  } catch (e) { console.warn('turnstile unreachable, letting the booking through', e); return; }
  if (res.success !== true) { console.warn('turnstile failed', res['error-codes']); throw new HttpError(400, msg); }
}

serve(async (req, body) => {
  const lang = body.lang === 'en' ? 'en' : 'ar', m = MSG[lang];
  if (str(body.website, 200)) return { ok: true }; // honeypot filled: a bot. Pretend it worked.

  const name = str(body.name, 120).replace(/\s+/g, ' ');
  const phone = cleanPhone(str(body.phone, 30));
  const governorate = str(body.governorate, 40);
  const address = str(body.address, 300);
  const date = str(body.date, 10);
  const slot = SLOTS.includes(str(body.slot, 20)) ? str(body.slot, 20) : 'any';
  const service = str(body.service, 40) in SERVICES ? str(body.service, 40) : '';
  const complaint = str(body.complaint, 1000);
  const link = str(body.map_link, 500);
  const email = str(body.email, 254).toLowerCase(); // optional: the patient gets a booking summary (notify-email)
  const wantedDoctor = FOUNDER_NAMES[str(body.doctor, 20)] ?? '';
  if (name.length < 2) throw new HttpError(400, m.name);
  if (!phone) throw new HttpError(400, m.phone);
  if (!GOVERNORATES.includes(governorate)) throw new HttpError(400, m.gov);
  if (address.length < 3) throw new HttpError(400, m.addr);
  const today = cairoToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < addDays(today, -1) || date > addDays(today, 92)) throw new HttpError(400, m.date);
  if (email && !/^[^@\s<>,;"]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/.test(email)) throw new HttpError(400, m.email);
  if (link && !/^https:\/\/\S+$/i.test(link)) throw new HttpError(400, m.link);
  if (body.consent !== true) throw new HttpError(400, m.consent);
  let lat = Number(body.lat), lng = Number(body.lng);
  if (!(Number.isFinite(lat) && Number.isFinite(lng) && body.lat !== '' && inEgypt(lat, lng))) {
    const c = link ? coordsFromLink(link) : null;
    [lat, lng] = c ?? [NaN, NaN];
  }
  let fromShort = false;
  const ip = req.headers.get('cf-connecting-ip')?.trim() || (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || 'unknown';
  if (TURNSTILE_SECRET) await checkTurnstile(str(body.turnstile, 2048), ip, m.bot);

  // Rate limits. CF-Connecting-IP is set by Cloudflare in front of Supabase and can't be faked by the caller
  // (Cloudflare rejects requests that try); the first X-Forwarded-For entry is the fallback (Cloudflare rewrites it too).
  const ipHash = await sha256('nile-booking|' + ip);
  const hourAgo = new Date(Date.now() - 3600e3).toISOString();
  const { count: recent } = await admin.from('patient_requests').select('id', { count: 'exact', head: true }).eq('ip_hash', ipHash).gte('created_at', hourAgo);
  if ((recent ?? 0) >= PER_IP_PER_HOUR) throw new HttpError(429, m.many);
  const tenAgo = new Date(Date.now() - 600e3).toISOString();
  const { count: dup } = await admin.from('patient_requests').select('id', { count: 'exact', head: true }).eq('phone', phone).eq('source', 'website').gte('created_at', tenAgo);
  if ((dup ?? 0) > 0) return { ok: true }; // already received (double submit)
  // Same phone at most 3 times a day (a real patient books once; a script reuses numbers).
  const dayAgo = new Date(Date.now() - 864e5).toISOString();
  const { count: sameDay } = await admin.from('patient_requests').select('id', { count: 'exact', head: true }).eq('phone', phone).eq('source', 'website').gte('created_at', dayAgo);
  if ((sameDay ?? 0) >= PHONE_PER_DAY) throw new HttpError(429, m.many);
  // Site-wide: far more bookings in an hour than the business ever gets means a flood. Past BURST_PER_HOUR they still come in
  // but go to the founders (no auto-booked doctor visits); past MAX_PER_HOUR they are refused.
  const { count: siteHour } = await admin.from('patient_requests').select('id', { count: 'exact', head: true }).eq('source', 'website').gte('created_at', hourAgo);
  if ((siteHour ?? 0) >= MAX_PER_HOUR) throw new HttpError(429, m.many);
  const burst = (siteHour ?? 0) >= BURST_PER_HOUR;
  if (burst) console.warn(`booking burst: ${siteHour} website bookings in the last hour; routing to founders`);

  // Only after the limits above, so a flood can't turn into a flood of map lookups.
  if (!burst && link && !(Number.isFinite(lat) && Number.isFinite(lng))) {
    const c = await coordsFromShortLink(link);
    if (c) { [lat, lng] = c; fromShort = true; }
  }
  let fromText = false;
  if (!burst && !(Number.isFinite(lat) && Number.isFinite(lng))) {
    const c = await coordsFromAddress(address, governorate);
    if (c) { [lat, lng] = c; fromText = true; }
  }
  const hasPin = Number.isFinite(lat) && Number.isFinite(lng);
  const notes = [wantedDoctor && `Patient asked for ${wantedDoctor}`, complaint && `Complaint: ${complaint}`, link && `Map: ${link}`, fromShort && 'Pin read from the shared Google Maps link', fromText && 'Location estimated from the typed address (area level): confirm the exact place by phone', burst ? 'Arrived during an unusual burst of website bookings: check it is real' : '', 'Booked on the website'].filter(Boolean).join(' · ').slice(0, 2000);
  // Without a pin, or when the patient picked a doctor, the request goes to the founders instead of being auto-assigned.
  const autoRoute = hasPin && !burst && !wantedDoctor;
  const { data, error } = await admin.rpc('create_patient_request', { p: {
    patient_name: name, phone, address, governorate, lat: autoRoute ? lat : '', lng: autoRoute ? lng : '', preferred_date: date < today ? today : date,
    preferred_slot: slot, service, session_type: 'Home visit', duration_min: SERVICES[service], condition: complaint.slice(0, 500), notes,
    source: 'website', lang, ip_hash: ipHash, email,
  } });
  if (error) { console.error(error); throw new HttpError(500, 'Server error'); }
  return { ok: true, status: (data as Record<string, unknown>)?.status ?? 'new' };
});
