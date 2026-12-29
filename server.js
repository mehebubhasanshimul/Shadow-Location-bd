/* ============================================================
   SHADOW LOCATION — Final Backend (Render-ready)
   ============================================================ */

const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const path = require('path');

const CONFIG = {
  PORT: process.env.PORT || 3001,

  OMKAR_KEY : 'ok_13784732ae7b2884a8b4d5cfe6de56eb',
  OMKAR_URL : 'https://carrier-lookup-api.omkar.cloud/lookup',

  RAPIDAPI_KEY : '0ccf07647fmsh61934dfd86ea9b0p131837jsnfed130624f70',
  RAPIDAPI_HOST: 'truecaller-api11.p.rapidapi.com'
};

const app = express();
app.use(cors());
app.use(express.json());

/* ---------------- 1. OMKAR CARRIER LOOKUP ---------------- */
app.get('/api/carrier', async (req, res) => {
  const phone = req.query.phone;
  if (!phone) return res.status(400).json({ error: 'phone required' });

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
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=1&q=${encodeURIComponent(q)}`,
      { headers: { 'User-Agent': 'ShadowLocation/1.0' }, timeout: 6000 }
    );
    const data = await r.json();
    res.json({ ok: true, data: data[0] || null });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 4. REVERSE GEO (lat/lng → address) ---------------- */
app.get('/api/reverse', async (req, res) => {
  const { lat, lng } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat & lng required' });
  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/reverse?format=json&addressdetails=1&lat=${lat}&lon=${lng}`,
      { headers: { 'User-Agent': 'ShadowLocation/1.0' }, timeout: 6000 }
    );
    const data = await r.json();
    res.json({ ok: true, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 5. OPEN-SOURCE IP ---------------- */
app.get('/api/ip', async (req, res) => {
  try {
    const r = await fetch('https://ipwho.is/', { timeout: 5000 });
    const data = await r.json();
    res.json({ ok: true, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 6. OVERPASS TOWERS ---------------- */
app.get('/api/towers', async (req, res) => {
  const { lat, lng, radius = 5000 } = req.query;
  if (!lat || !lng) return res.status(400).json({ error: 'lat & lng required' });
  const q = `
    [out:json][timeout:15];
    (
      node["man_made"="mast"](around:${radius},${lat},${lng});
      node["tower:type"="communication"](around:${radius},${lat},${lng});
      way["man_made"="tower"](around:${radius},${lat},${lng});
    );
    out center 20;
  `;
  try {
    const r = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      body: 'data=' + encodeURIComponent(q),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      timeout: 16000
    });
    const data = await r.json();
    res.json({ ok: true, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- STATIC FRONTEND ---------------- */
app.use(express.static(__dirname));
app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
app.get('/health', (req, res) => res.json({ status: 'ok', service: 'SHADOW LOCATION' }));

app.listen(CONFIG.PORT, () => {
  console.log(`✅ SHADOW LOCATION backend running → http://localhost:${CONFIG.PORT}`);
});
