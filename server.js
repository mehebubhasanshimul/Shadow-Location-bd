/* ============================================================
   SHADOW LOCATION — Final Backend (Render-ready, no ads)
   ============================================================ */

const express = require('express');
const cors = require('cors');
const fetch = require('node-fetch');
const path = require('path');

/* ---------------- CONFIG ---------------- */
const CONFIG = {
  PORT: process.env.PORT || 3001,

  // Omkar Carrier API (আপনার দেওয়া key)
  OMKAR_KEY : 'ok_13784732ae7b2884a8b4d5cfe6de56eb',
  OMKAR_URL : 'https://carrier-lookup-api.omkar.cloud/lookup',

  // Truecaller RapidAPI
  RAPIDAPI_KEY : '0ccf07647fmsh61934dfd86ea9b0p131837jsnfed130624f70',
  RAPIDAPI_HOST: 'truecaller-api11.p.rapidapi.com',

  // GitHub configs (ঐচ্ছিক)
  GITHUB_RAW: 'https://raw.githubusercontent.com/itxbilalh/apps-configs/main/'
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
    const url = `${CONFIG.OMKAR_URL}?phone=${encodeURIComponent(phone)}`;
    const r = await fetch(url, {
      headers: { 'API-Key': CONFIG.OMKAR_KEY },
      timeout: 6000
    });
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
      timeout: 7000
    });
    const data = await r.json().catch(() => ({}));
    res.status(r.status).json({ ok: r.ok, status: r.status, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 3. GEO (OpenStreetMap Nominatim) ---------------- */
app.get('/api/geo', async (req, res) => {
  const q = req.query.q;
  if (!q) return res.status(400).json({ error: 'q required' });

  try {
    const r = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`,
      { headers: { 'User-Agent': 'ShadowLocation/1.0' }, timeout: 6000 }
    );
    const data = await r.json();
    res.json({ ok: true, data: data[0] || null });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 4. OPEN-SOURCE IP INFO ---------------- */
app.get('/api/ip', async (req, res) => {
  try {
    const r = await fetch('https://ipwho.is/', { timeout: 5000 });
    const data = await r.json();
    res.json({ ok: true, data });
  } catch (e) {
    res.status(502).json({ error: e.message });
  }
});

/* ---------------- 5. OVERPASS — NEARBY TOWERS (OSM) ---------------- */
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

/* ---------------- START ---------------- */
app.listen(CONFIG.PORT, () => {
  console.log(`✅ SHADOW LOCATION backend running → http://localhost:${CONFIG.PORT}`);
});
