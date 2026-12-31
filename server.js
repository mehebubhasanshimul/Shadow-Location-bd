/* ============================================================
   SHADOW LOCATION — Backend (Render-ready, last-tower zone)
   ============================================================ */

const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const CONFIG = {
  PORT: process.env.PORT || 3001,
  OMKAR_KEY: process.env.OMKAR_API_KEY,
  OMKAR_URL: process.env.OMKAR_URL || 'https://carrier-lookup-api.omkar.cloud/lookup',
  RAPIDAPI_KEY: process.env.RAPIDAPI_KEY,
  RAPIDAPI_HOST: process.env.RAPIDAPI_HOST || 'truecaller-api11.p.rapidapi.com'
};

const app = express();
app.set('trust proxy', 1);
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

/* ---------------- helpers ---------------- */
async function fetchWithTimeout(url, opts = {}, ms = 7000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), ms);
  try {
    return await fetch(url, { ...opts, signal: ctl.signal });
  } finally {
    clearTimeout(t);
  }
}

const cache = new Map();
const CACHE_TTL = 10 * 60 * 1000;
const CACHE_MAX = 600;

function cached(key, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < CACHE_TTL) return Promise.resolve(hit.v);
  return fn().then(v => {
    if (cache.size >= CACHE_MAX) {
      const first = cache.keys().next().value;
      cache.delete(first);
    }
    cache.set(key, { v, t: Date.now() });
    return v;
  });
}

function normalizeCountryCode(cc) {
  return String(cc || 'bd').toLowerCase().slice(0, 2);
}

function getClientIp(req) {
  const xff = (req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  let ip = xff || req.ip || req.socket.remoteAddress || '';
  if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  if (ip === '::1' || ip === '127.0.0.1') return '';
  return ip;
}

/* ---------------- 1. CARRIER ---------------- */
app.get('/api/carrier', async (req, res) => {
  const phone = req.query.phone;
  if (!phone) return res.status(400).json({ error: 'phone required' });

  const digits = String(phone).replace(/\D/g, '');
  let prefix = '';
  if (digits.startsWith('880') && digits.length >= 13) prefix = '0' + digits.slice(3, 5);
  else if (digits.startsWith('01') && digits.length === 11) prefix = digits.slice(0, 3);

  if (prefix && BD_CARRIER_PREFIXES[prefix]) {
    const local = {
      carrier: BD_CARRIER_PREFIXES[prefix],
      prefix,
      country: 'Bangladesh'
    };
    return res.json({
      ok: true, status: 200,
      source: 'Local Bangladesh prefix database',
      raw: local, data: local
    });
  }

  if (!CONFIG.OMKAR_KEY) {
    return res.status(503).json({
      ok: false, optional: true, source: 'Omkar',
      error: 'OMKAR_API_KEY is not configured'
    });
  }

  try {
    const out = await cached('carrier:' + digits, async () => {
      const url = `${CONFIG.OMKAR_URL}?phone=${encodeURIComponent(phone)}`;
      const r = await fetchWithTimeout(url, {
        headers: { 'API-Key': CONFIG.OMKAR_KEY }
      }, 7000);
      const data = await r.json().catch(() => ({}));
      return { status: r.status, ok: r.ok, data };
    });
    res.status(out.status).json({
      ok: out.ok, status: out.status,
      raw: out.data, data: out.data
    });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 2. TRUECALLER ---------------- */
app.post('/api/truecaller', async (req, res) => {
  let { phone } = req.body;
  const countryCode = normalizeCountryCode(req.body.countryCode);
  if (!phone) return res.status(400).json({ error: 'phone required' });

  if (!CONFIG.RAPIDAPI_KEY) {
    return res.status(503).json({
      ok: false, optional: true, source: 'Truecaller via RapidAPI',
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
    const out = await cached('tc:' + countryCode + ':' + digits, async () => {
      const r = await fetchWithTimeout(`https://${CONFIG.RAPIDAPI_HOST}/v2.php`, {
        method: 'POST',
        headers: {
          'x-rapidapi-key': CONFIG.RAPIDAPI_KEY,
          'x-rapidapi-host': CONFIG.RAPIDAPI_HOST,
          'Content-Type': `multipart/form-data; boundary=${boundary}`
        },
        body
      }, 8000);
      const raw = await r.json().catch(() => ({}));
      return { status: r.status, ok: r.ok, raw };
    });

    let hint = null;
    if (!out.ok && out.status === 403) {
      const msg = JSON.stringify(out.raw || '');
      if (/not subscribed/i.test(msg)) hint = 'RapidAPI subscription missing';
    }

    res.status(out.status).json({
      ok: out.ok, status: out.status,
      hint,
      raw: out.raw,
      data: normalizeTruecaller(out.raw)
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
    carrier: d.carrier || d.operator || d.network || null,
    country: d.country || d.countryCode || d.country_code || null,
    spam: d.spam || d.spamScore || d.spam_score || d.spamType || null,
    tags: Array.isArray(d.tags) ? d.tags : (typeof d.tag === 'string' ? [d.tag] : []),
    name: d.name || d.displayName || d.display_name || null,
    address: d.address || d.addresses || d.location || null,
    email: d.email || d.emails || null,
    score: (d.score !== undefined && d.score !== null) ? d.score
         : (d.rating !== undefined && d.rating !== null) ? d.rating : null
  };

  const hasAny = out.carrier || out.country || out.spam || out.tags.length ||
                 out.name || out.address || out.email || out.score !== null;
  return hasAny ? out : null;
}

/* ---------------- 3. GEO (3 fallbacks) ---------------- */
app.get('/api/geo', async (req, res) => {
  const q = req.query.q;
  if (!q) return res.status(400).json({ error: 'q required' });

  const attempts = [
    {
      source: 'Photon / OpenStreetMap',
      url: `https://photon.komoot.io/api/?limit=1&q=${encodeURIComponent(q)}`,
      pick: (payload) => {
        const f = payload.features?.[0];
        if (!f) return null;
        return {
          lat: String(f.geometry.coordinates[1]),
          lon: String(f.geometry.coordinates[0]),
          display_name: [
            f.properties.name,
            f.properties.district,
            f.properties.city,
            f.properties.state,
            f.properties.country
          ].filter(Boolean).join(', ')
        };
      }
    },
    {
      source: 'BigDataCloud forward geocoding',
      url: `https://api.bigdatacloud.net/data/forward-geocode-client?query=${encodeURIComponent(q)}&localityLanguage=en`,
      pick: (payload) => {
        if (payload.latitude == null || payload.longitude == null) return null;
        return {
          lat: String(payload.latitude),
          lon: String(payload.longitude),
          display_name: [
            payload.locality,
            payload.city,
            payload.principalSubdivision,
            payload.countryName
          ].filter(Boolean).join(', ')
        };
      }
    },
    {
      source: 'Nominatim / OpenStreetMap',
      url: `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&q=${encodeURIComponent(q)}`,
      pick: (payload) => payload[0] || null
    }
  ];

  for (const a of attempts) {
    try {
      const r = await fetchWithTimeout(a.url, {
        headers: { 'User-Agent': 'ShadowLocation/1.0 (public-data-console)' }
      }, 6500);
      if (!r.ok) continue;
      const payload = await r.json();
      const picked = a.pick(payload);
      if (picked) {
        return res.json({
          ok: true,
          source: a.source,
          raw: payload,
          data: picked
        });
      }
    } catch (_) {}
  }
  return res.status(502).json({ ok: false, error: 'Geocoding services are unavailable' });
});

/* ---------------- 4. REVERSE GEO (3 fallbacks) ---------------- */
app.get('/api/reverse', async (req, res) => {
  const { lat, lng } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat & lng required' });

  const attempts = [
    {
      source: 'BigDataCloud reverse geocoding',
      url: `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(lat)}&longitude=${encodeURIComponent(lng)}&localityLanguage=en`,
      pick: (data) => ({
        display_name: [
          data.locality, data.city, data.principalSubdivision, data.countryName
        ].filter(Boolean).join(', '),
        address: {
          suburb: data.locality || '',
          city: data.city || '',
          state_district: data.principalSubdivision || '',
          state: data.principalSubdivision || '',
          country: data.countryName || ''
        }
      })
    },
    {
      source: 'Photon reverse geocoding',
      url: `https://photon.komoot.io/reverse?lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}&limit=1`,
      pick: (payload) => {
        const f = payload.features?.[0];
        if (!f) return null;
        const p = f.properties || {};
        return {
          display_name: [p.name, p.district, p.city, p.state, p.country].filter(Boolean).join(', '),
          address: {
            suburb: p.district || p.locality || p.name || '',
            city: p.city || '',
            state_district: p.county || p.state || '',
            state: p.state || '',
            country: p.country || ''
          }
        };
      }
    },
    {
      source: 'Nominatim / OpenStreetMap',
      url: `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${encodeURIComponent(lat)}&lon=${encodeURIComponent(lng)}`,
      pick: (data) => data
    }
  ];

  for (const a of attempts) {
    try {
      const r = await fetchWithTimeout(a.url, {
        headers: { 'User-Agent': 'ShadowLocation/1.0 (public-data-console)' }
      }, 6500);
      if (!r.ok) continue;
      const payload = await r.json();
      const picked = a.pick(payload);
      if (picked) {
        return res.json({
          ok: true,
          source: a.source,
          raw: payload,
          data: picked
        });
      }
    } catch (_) {}
  }
  return res.status(502).json({ ok: false, error: 'Reverse geocoding services are unavailable' });
});

/* ---------------- 5. CLIENT IP ---------------- */
app.get('/api/ip', async (req, res) => {
  const clientIp = getClientIp(req);

  const endpoints = clientIp
    ? [
        `https://ipwho.is/${encodeURIComponent(clientIp)}`,
        `https://ipapi.co/${encodeURIComponent(clientIp)}/json/`,
        `https://freeipapi.com/api/json/${encodeURIComponent(clientIp)}`
      ]
    : [
        'https://ipwho.is/',
        'https://ipapi.co/json/',
        'https://freeipapi.com/api/json'
      ];

  for (const endpoint of endpoints) {
    try {
      const r = await fetchWithTimeout(endpoint, {}, 5500);
      if (!r.ok) continue;
      const raw = await r.json();

      let normalized = raw;
      if (endpoint.includes('ipapi.co')) {
        normalized = {
          success: !raw.error,
          ip: raw.ip, city: raw.city, region: raw.region,
          country: raw.country_name, country_code: raw.country_code,
          latitude: raw.latitude, longitude: raw.longitude,
          timezone: { id: raw.timezone },
          connection: { isp: raw.org, org: raw.org, asn: raw.asn }
        };
      } else if (endpoint.includes('freeipapi')) {
        normalized = {
          success: true,
          ip: raw.ipAddress, city: raw.cityName, region: raw.regionName,
          country: raw.countryName, country_code: raw.countryCode,
          latitude: raw.latitude, longitude: raw.longitude,
          timezone: { id: raw.timeZone }, connection: {}
        };
      }

      return res.json({
        ok: true,
        source: endpoint,
        clientIp: clientIp || 'server',
        raw,
        data: normalized
      });
    } catch (_) {}
  }
  return res.status(502).json({ ok: false, error: 'IP geolocation services are unavailable' });
});

/* ---------------- 6. TOWERS (5 mirrors, empty-safe) ---------------- */
app.get('/api/towers', async (req, res) => {
  const { lat, lng, radius = 5000 } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat & lng required' });

  const latitude = Number(lat);
  const longitude = Number(lng);
  const scanRadius = Math.min(Math.max(Number(radius) || 5000, 500), 15000);

  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) {
    return res.status(400).json({ error: 'invalid coordinates' });
  }

  const q = `
    [out:json][timeout:15];
    (
      node["man_made"="mast"](around:${scanRadius},${latitude},${longitude});
      node["man_made"="tower"](around:${scanRadius},${latitude},${longitude});
      node["tower:type"="communication"](around:${scanRadius},${latitude},${longitude});
      node["telecom"](around:${scanRadius},${latitude},${longitude});
      node["communication:microwave"](around:${scanRadius},${latitude},${longitude});
      way["man_made"="tower"](around:${scanRadius},${latitude},${longitude});
      way["tower:type"="communication"](around:${scanRadius},${latitude},${longitude});
      relation["man_made"="mast"](around:${scanRadius},${latitude},${longitude});
      relation["tower:type"="communication"](around:${scanRadius},${latitude},${longitude});
    );
    out tags center 80;
  `;

  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
    'https://overpass.nchc.org.tw/api/interpreter'
  ];

  for (const endpoint of endpoints) {
    try {
      const r = await fetchWithTimeout(endpoint, {
        method: 'POST',
        body: 'data=' + encodeURIComponent(q),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
      }, 9000);
      if (!r.ok) continue;
      const data = await r.json();
      if (!data || !Array.isArray(data.elements)) continue;
      return res.json({
        ok: true,
        data,
        raw: data,
        source: 'OpenStreetMap Overpass API',
        mirror: endpoint
      });
    } catch (_) {}
  }

  // none of the mirrors responded — still report success with empty list so UI stays calm
  return res.json({
    ok: true,
    data: { elements: [] },
    raw: { elements: [], note: 'all overpass mirrors failed' },
    source: 'OpenStreetMap Overpass API',
    mirror: null,
    empty: true
  });
});

/* ---------------- 7. PROVIDERS ---------------- */
app.get('/api/providers', (req, res) => {
  res.json({
    ok: true,
    providers: [
      { name: 'Bangladesh prefix database', type: 'keyless', status: 'active' },
      { name: 'Photon geocoding', type: 'keyless', status: 'active' },
      { name: 'BigDataCloud forward geocoding', type: 'keyless', status: 'active' },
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
const BLOCKED = new Set([
  'server.js', 'package.json', 'package-lock.json',
  '.gitignore', 'yarn.lock', 'README.md'
]);

app.use((req, res, next) => {
  const p = req.path.replace(/^\//, '');
  if (BLOCKED.has(p)) return res.status(404).end();
  next();
});

app.use(express.static(__dirname));

const indexPath = path.join(__dirname, 'index.html');
if (fs.existsSync(indexPath)) {
  app.get('/', (req, res) => res.sendFile(indexPath));
} else {
  app.get('/', (req, res) => res.status(500).send('index.html not found in repo root'));
}

app.get('/health', (req, res) => {
  res.json({ status: 'ok', service: 'SHADOW LOCATION' });
});

app.listen(CONFIG.PORT, () => {
  console.log(`✅ SHADOW LOCATION backend running → http://localhost:${CONFIG.PORT}`);
  console.log(`📁 serving index from: ${indexPath} (${fs.existsSync(indexPath) ? 'found' : 'MISSING'})`);
});
