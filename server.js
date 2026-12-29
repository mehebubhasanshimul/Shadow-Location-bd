/* ============================================================
   SHADOW LOCATION — Final Backend Proxy (no .env required)
   Run: node server.js
   ============================================================ */

const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');

/* ---------------- HARDCODED CONFIG ---------------- */
const CONFIG = {
  PORT: 3001,

  RAPIDAPI_KEY : '0ccf07647fmsh61934dfd86ea9b0p131837jsnfed130624f70',
  RAPIDAPI_HOST: 'truecaller-api11.p.rapidapi.com',

  // Omkar key না থাকলে খালি রাখুন — 401 এলে এখানে বসান
  OMKAR_KEY: '',

  GITHUB_RAW: 'https://raw.githubusercontent.com/itxbilalh/apps-configs/main/',
  GITHUB_CONFIG_CANDIDATES: [
    'sim-owner-details-new.json',
    'zeetech-config.json',
    'a1pha-8171-config.json'
  ],

  DEFAULT_CONFIG: {
    ads_enabled: true,
    banner_ads_enabled: true,
    interstitial_enabled: true,
    app_open_enabled: true,
    interstitial_ad_interval: 1,
    whatsapp: {
      enabled: false,
      url: 'https://wa.me/+15558397259?text=hii'
    }
  }
};

/* ---------------- APP INIT ---------------- */
const app = express();
app.use(cors());
app.use(express.json());

/* ---------------- 1. CARRIER LOOKUP (Omkar) ---------------- */
app.get('/api/carrier', async (req, res) => {
  const phone = req.query.phone;
  if (!phone) return res.status(400).json({ error: 'phone required' });

  try {
    const headers = {};
    if (CONFIG.OMKAR_KEY) headers['Authorization'] = `Bearer ${CONFIG.OMKAR_KEY}`;

    const r = await fetch(
      `https://carrier-lookup-api.omkar.cloud/lookup?phone=${encodeURIComponent(phone)}`,
      { headers, timeout: 5000 }
    );
    const data = await r.json().catch(() => ({}));
    res.status(r.status).json({ ok: r.ok, status: r.status, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 2. TRUECALLER (RapidAPI) ---------------- */
app.post('/api/truecaller', async (req, res) => {
  const { phone, countryCode = 'bd' } = req.body;
  if (!phone) return res.status(400).json({ error: 'phone required' });

  const boundary = '---011000010111000001101001';
  const body =
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="countryCode"\r\n\r\n${countryCode}\r\n` +
    `--${boundary}\r\n` +
    `Content-Disposition: form-data; name="phone"\r\n\r\n${phone}\r\n` +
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
      timeout: 6000
    });
    const data = await r.json().catch(() => ({}));
    res.status(r.status).json({ ok: r.ok, status: r.status, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 3. GITHUB CONFIGS PROXY ---------------- */
app.get('/api/configs/*', async (req, res) => {
  const p = req.params[0];
  try {
    const r = await fetch(CONFIG.GITHUB_RAW + p, { timeout: 5000 });
    const text = await r.text();
    res.status(r.status).type('application/json').send(text);
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 4. APP CONFIG (ads + whatsapp) ---------------- */
app.get('/api/config', async (req, res) => {
  // ১. GitHub raw
  for (const file of CONFIG.GITHUB_CONFIG_CANDIDATES) {
    try {
      const r = await fetch(CONFIG.GITHUB_RAW + file, { timeout: 4000 });
      if (r.ok) {
        const data = await r.json();
        return res.json({ ok: true, source: 'github:' + file, data });
      }
    } catch (e) { /* ignore */ }
  }

  // ২. লোকাল config.json
  try {
    const local = path.join(__dirname, 'config.json');
    if (fs.existsSync(local)) {
      const data = JSON.parse(fs.readFileSync(local, 'utf8'));
      return res.json({ ok: true, source: 'local', data });
    }
  } catch (e) { /* ignore */ }

  // ৩. ডিফল্ট
  res.json({ ok: true, source: 'default', data: CONFIG.DEFAULT_CONFIG });
});

/* ---------------- 5. GEO (OpenStreetMap Nominatim) ---------------- */
app.get('/api/geo', async (req, res) => {
  const q = req.query.q;
  if (!q) return res.status(400).json({ error: 'q required' });

  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`,
      { headers: { 'User-Agent': 'ShadowLocation/1.0' }, timeout: 5000 }
    );
    const data = await r.json();
    res.json({ ok: true, data: data[0] || null });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 6. OPEN-SOURCE IP INFO (ipwho.is) ---------------- */
app.get('/api/ip', async (req, res) => {
  try {
    const r = await fetch('https://ipwho.is/', { timeout: 5000 });
    const data = await r.json();
    res.json({ ok: true, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 7. OVERPASS — NEARBY TOWERS (OSM) ---------------- */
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
      timeout: 15000
    });
    const data = await r.json();
    res.json({ ok: true, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 8. STATIC FRONTEND ---------------- */
app.use(express.static(__dirname));

app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

/* ---------------- HEALTH ---------------- */
app.get('/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'SHADOW LOCATION',
    time: new Date().toISOString()
  });
});

/* ---------------- START ---------------- */
app.listen(CONFIG.PORT, () => {
  console.log(`✅ SHADOW LOCATION backend running → http://localhost:${CONFIG.PORT}`);
  console.log(`   Open http://localhost:${CONFIG.PORT} in your browser`);
});
