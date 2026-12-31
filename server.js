/* ============================================================
   SHADOW LOCATION — Final Backend (Render-ready)
   ============================================================ */

const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const path = require('path');

const CONFIG = {
  PORT: process.env.PORT || 3001,
  OMKAR_KEY: process.env.OMKAR_API_KEY,
  OMKAR_URL: process.env.OMKAR_URL || 'https://carrier-lookup-api.omkar.cloud/lookup',
  RAPIDAPI_KEY: process.env.RAPIDAPI_KEY,
  RAPIDAPI_HOST: process.env.RAPIDAPI_HOST || 'truecaller-api11.p.rapidapi.com'
};

const app = express();
app.use(cors());
app.use(express.json());
app.disable('x-powered-by');

const BD_CARRIER_PREFIXES = {
  '013': 'Grameenphone', '017': 'Grameenphone',
  '014': 'Banglalink', '019': 'Banglalink',
  '015': 'Teletalk',
  '016': 'Robi', '018': 'Robi',
  '011': 'Citycell'
};

/* ---------------- 1. OMKAR CARRIER LOOKUP ---------------- */
app.get('/api/carrier', async (req, res) => {
  const phone = req.query.phone;
  if (!phone) return res.status(400).json({ error: 'phone required' });
  const digits = String(phone).replace(/\D/g, '');
  let prefix = '';
  if (digits.startsWith('880') && digits.length >= 13) prefix = '0' + digits.slice(3, 5);
  else if (digits.startsWith('01') && digits.length === 11) prefix = digits.slice(0, 3);
  if (prefix && BD_CARRIER_PREFIXES[prefix]) {
    return res.json({
      ok: true,
      status: 200,
      source: 'Local Bangladesh prefix database',
      data: { carrier: BD_CARRIER_PREFIXES[prefix], prefix, country: 'Bangladesh' }
    });
  }
  if (!CONFIG.OMKAR_KEY) {
    return res.status(503).json({
      ok: false,
      optional: true,
      source: 'Omkar',
      error: 'OMKAR_API_KEY is not configured'
    });
  }

  try {
    const url = `${CONFIG.OMKAR_URL}?phone=${encodeURIComponent(phone)}`;
    const r = await fetch(url, {
      headers: { 'API-Key': CONFIG.OMKAR_KEY },
      timeout: 7000
    });
    const data = await r.json().catch(() => ({}));
    res.status(r.status).json({ ok: r.ok, status: r.status, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 2. TRUECALLER (RapidAPI) ---------------- */
app.post('/api/truecaller', async (req, res) => {
  let { phone, countryCode = 'bd' } = req.body;
  if (!phone) return res.status(400).json({ error: 'phone required' });
  if (!CONFIG.RAPIDAPI_KEY) {
    return res.status(503).json({
      ok: false,
      optional: true,
      source: 'Truecaller via RapidAPI',
      error: 'RAPIDAPI_KEY is not configured'
    });
  }

  let digits = String(phone).replace(/\D/g, '');
  if (countryCode === 'bd') {
    if (digits.startsWith('880') && digits.length >= 13) digits = digits.slice(3);
    if (digits.startsWith('0') && digits.length === 11) digits = digits.slice(1);
  } else if (countryCode === 'in') {
    if (digits.startsWith('91') && digits.length === 12) digits = digits.slice(2);
  } else {
    if (digits.startsWith('1') && digits.length === 11) digits = digits.slice(1);
  }

  const boundary = '---011000010111000001101001';
  const body =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="countryCode"\r\n\r\n${countryCode}\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="phone"\r\n\r\n${digits}\r\n` +
    `--${boundary}--\r\n`;

  try {
    const r = await fetch(`https://${CONFIG.RAPIDAPI_HOST}/v2.php`, {
      method: 'POST',
      headers: {
        'x-rapidapi-key': CONFIG.RAPIDAPI_KEY,
        'x-rapidapi-host': CONFIG.RAPIDAPI_HOST,
        'Content-Type': `multipart/form-data; boundary=${boundary}`
      },
      body,
      timeout: 8000
    });
    const raw = await r.json().catch(() => ({}));
    res.status(r.status).json({
      ok: r.ok,
      status: r.status,
      raw: raw,
      data: normalizeTruecaller(raw)
    });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

function normalizeTruecaller(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw.data || raw.result || raw.response || raw;
  if (typeof d === 'string' || (d && d.error)) return null;

  const out = {
    name: d.name || d.full_name || d.displayName || d.fullName || null,
    carrier: d.carrier || d.operator || d.network || null,
    country: d.country || d.countryCode || d.country_code || null,
    spam: d.spam || d.spamScore || d.spam_score || d.spamType || null,
    tags: Array.isArray(d.tags) ? d.tags : (typeof d.tag === 'string' ? [d.tag] : []),
    email: d.email || (Array.isArray(d.emails) ? d.emails[0] : null) || null,
    phones: d.phones || (d.phone ? [{ number: d.phone }] : []),
    addresses: d.addresses || d.address || d.location || [],
    job: d.job || d.title || d.profession || null,
    company: d.company || d.organization || null,
    about: d.about || d.bio || d.description || null,
    score: d.score || d.trustScore || d.trust_score || null,
    photo: d.photo || d.avatar || d.image || d.image_url || null
  };

  const hasAny = out.name || out.carrier || out.country || out.email ||
    out.job || out.company || out.about ||
    (out.phones && out.phones.length) ||
    (out.addresses && out.addresses.length);
  return hasAny ? out : null;
}

/* ---------------- 3. GEO (Nominatim) ---------------- */
app.get('/api/geo', async (req, res) => {
  const q = req.query.q;
  if (!q) return res.status(400).json({ error: 'q required' });
  const endpoints = [
    `https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(q)}`,
    `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&q=${encodeURIComponent(q)}`
  ];
  for (const endpoint of endpoints) {
    try {
      const r = await fetch(endpoint, {
        headers: { 'User-Agent': 'ShadowLocation/1.0' },
        timeout: 7000
      });
      if (!r.ok) continue;
      const payload = await r.json();
      if (endpoint.includes('photon')) {
        const feature = payload.features?.[0];
        if (feature) {
          return res.json({
            ok: true,
            source: 'Photon / OpenStreetMap',
            data: {
              lat: String(feature.geometry.coordinates[1]),
              lon: String(feature.geometry.coordinates[0]),
              display_name: [feature.properties.name, feature.properties.city, feature.properties.state, feature.properties.country].filter(Boolean).join(', ')
            }
          });
        }
      } else if (payload[0]) {
        return res.json({ ok: true, source: 'Nominatim / OpenStreetMap', data: payload[0] });
      }
    } catch (_) {}
  }
  return res.status(502).json({ ok: false, error: 'Geocoding services are unavailable' });
});

/* ---------------- 4. REVERSE GEO (lat/lng → address) ---------------- */
app.get('/api/reverse', async (req, res) => {
  const { lat, lng } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat & lng required' });
  const endpoints = [
    `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=en`,
    `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`
  ];
  for (const endpoint of endpoints) {
    try {
      const r = await fetch(endpoint, {
        headers: { 'User-Agent': 'ShadowLocation/1.0' },
        timeout: 7000
      });
      if (!r.ok) continue;
      const data = await r.json();
      if (endpoint.includes('bigdatacloud')) {
        return res.json({
          ok: true,
          source: 'BigDataCloud',
          data: {
            display_name: [data.locality, data.city, data.principalSubdivision, data.countryName].filter(Boolean).join(', '),
            address: {
              suburb: data.locality || '',
              city: data.city || '',
              state_district: data.principalSubdivision || '',
              state: data.principalSubdivision || '',
              country: data.countryName || ''
            }
          }
        });
      }
      return res.json({ ok: true, source: 'Nominatim / OpenStreetMap', data });
    } catch (_) {}
  }
  return res.status(502).json({ ok: false, error: 'Reverse geocoding services are unavailable' });
});

/* ---------------- 5. OPEN-SOURCE IP ---------------- */
app.get('/api/ip', async (req, res) => {
  const endpoints = [
    'https://ipwho.is/',
    'https://ipapi.co/json/',
    'https://freeipapi.com/api/json'
  ];
  for (const endpoint of endpoints) {
    try {
      const r = await fetch(endpoint, { timeout: 6000 });
      if (!r.ok) continue;
      let data = await r.json();
      if (endpoint.includes('ipapi.co')) {
        data = {
          ip: data.ip,
          city: data.city,
          region: data.region,
          country: data.country_name,
          latitude: data.latitude,
          longitude: data.longitude,
          timezone: { id: data.timezone },
          connection: { isp: data.org, org: data.org, asn: data.asn }
        };
      } else if (endpoint.includes('freeipapi')) {
        data = {
          ip: data.ipAddress,
          city: data.cityName,
          region: data.regionName,
          country: data.countryName,
          latitude: data.latitude,
          longitude: data.longitude,
          timezone: { id: data.timeZone },
          connection: {}
        };
      }
      return res.json({ ok: true, source: endpoint, data });
    } catch (_) {}
  }
  return res.status(502).json({ ok: false, error: 'IP geolocation services are unavailable' });
});

/* ---------------- 6. OVERPASS TOWERS ---------------- */
app.get('/api/towers', async (req, res) => {
  const { lat, lng, radius = 5000 } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat & lng required' });
  const latitude = Number(lat);
  const longitude = Number(lng);
  const scanRadius = Math.min(Math.max(Number(radius) || 5000, 500), 20000);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'invalid coordinates' });
  }
  const q = `
    [out:json][timeout:15];
    (
      node["man_made"="mast"](around:${scanRadius},${latitude},${longitude});
      node["tower:type"="communication"](around:${scanRadius},${latitude},${longitude});
      way["man_made"="tower"](around:${scanRadius},${latitude},${longitude});
      relation["man_made"="mast"](around:${scanRadius},${latitude},${longitude});
      relation["tower:type"="communication"](around:${scanRadius},${latitude},${longitude});
    );
    out tags center 30;
  `;
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.nchc.org.tw/api/interpreter'
  ];

  for (const endpoint of endpoints) {
    try {
      const r = await fetch(endpoint, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(q),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        timeout: 16000
      });
      if (!r.ok) continue;
      const data = await r.json();
      return res.json({ ok: true, data, source: 'OpenStreetMap Overpass API' });
    } catch (_) {
      // Try the next public Overpass mirror.
    }
  }
  return res.status(502).json({ ok: false, error: 'OpenStreetMap tower services are unavailable' });
});

/* ---------------- 7. API PROVIDER STATUS ---------------- */
app.get('/api/providers', (req, res) => {
  res.json({
    ok: true,
    providers: [
      { name: 'Bangladesh prefix database', type: 'keyless', status: 'active' },
      { name: 'Photon geocoding', type: 'keyless', status: 'active' },
      { name: 'Nominatim / OpenStreetMap', type: 'keyless', status: 'active' },
      { name: 'BigDataCloud reverse geocoding', type: 'keyless', status: 'active' },
      { name: 'IP geolocation fallback chain', type: 'keyless', status: 'active' },
      { name: 'Overpass / OpenStreetMap towers', type: 'keyless', status: 'active' },
      { name: 'Omkar carrier lookup', type: 'optional key', status: CONFIG.OMKAR_KEY ? 'active' : 'key required' },
      { name: 'Truecaller via RapidAPI', type: 'optional key', status: CONFIG.RAPIDAPI_KEY ? 'active' : 'key required' }
    ]
  });
});

/* ---------------- STATIC FRONTEND ---------------- */
app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'SHADOW LOCATION' }));

app.listen(CONFIG.PORT, () => {
  console.log(`✅ SHADOW LOCATION backend running → http://localhost:${CONFIG.PORT}`);
});
