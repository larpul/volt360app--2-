'use strict';

// Small dependency-free uploads backend for the Volt360 app.
// Stores uploaded files on disk (a Docker volume) and serves them back.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.env.PORT || 4000);
const DATA_DIR = process.env.DATA_DIR || '/data/uploads';

if (!process.env.VERCEL) fs.mkdirSync(DATA_DIR, { recursive: true });

const TYPES = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.pdf': 'application/pdf'
};

// ---- Roof scan: Google Solar API data + an AI look at the satellite image ----
// A prospect counts as "no solar yet" when Google has roof data for the address but
// the AI sees no panels on the roof. SOLAR_API_KEY must be a server-side Google Cloud
// key with the Solar API and Static Maps enabled; both come from env_file.
const SOLAR_API_KEY = process.env.GOOGLE_SOLAR_API_KEY || process.env.GOOGLE_MAPS_API_KEY || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const scanCache = new Map();

// ---- Digital Business Card: QR sharing and scan tracking ----
// Card data and scan records are stored as JSON files next to the uploads directory.
const CARD_FILE = path.join(path.dirname(DATA_DIR), 'card.json');
const SCANS_FILE = path.join(path.dirname(DATA_DIR), 'scans.json');

// ---- Team knocks: the shared door-knock log behind the Follow-ups leaderboard ----
// Every rep's device posts its knocks here, so the list ranks the whole team's week
// instead of one phone's session. Old entries are pruned on write.
const KNOCKS_FILE = path.join(path.dirname(DATA_DIR), 'knocks.json');
const KNOCK_WEEK_DAYS = 7;
const KNOCK_RETENTION_DAYS = 70;
const DAY_MS = 24 * 60 * 60 * 1000;

// Knocks per rep over the last KNOCK_WEEK_DAYS days, largest first.
function knockLeaderboard() {
    const since = Date.now() - KNOCK_WEEK_DAYS * DAY_MS;
    const totals = {};
    readJsonFile(KNOCKS_FILE, []).forEach(function (entry) {
        const rep = String((entry && entry.rep) || '').trim();
        const at = Date.parse(entry && entry.at);
        if (!rep || !isFinite(at) || at < since) { return; }
        totals[rep] = (totals[rep] || 0) + 1;
    });
    const reps = Object.keys(totals).map(function (rep) {
        return { name: rep, knocks: totals[rep] };
    }).sort(function (a, b) {
        return b.knocks - a.knocks || a.name.localeCompare(b.name);
    });
    return {
        days: KNOCK_WEEK_DAYS,
        reps: reps,
        total: reps.reduce(function (sum, rep) { return sum + rep.knocks; }, 0)
    };
}

// Google Sheets integration — each QR scan is logged as a new spreadsheet row.
const sheets = require('./google-sheets');
const calendar = require('./google-calendar');
const email = require('./email');
const notifications = require('./notifications');
const sms = require('./sms');
const voltage = require('./voltage-feed');
const DEVICES_FILE = path.join(path.dirname(DATA_DIR), 'devices.json');
const integration = require('./integration-api');
const integrationStore = require('./integration-store').fileStore(path.join(path.dirname(DATA_DIR), 'integration.json'), voltageData);

// Every device's records plus the server's own, as buildExport() takes them.
function voltageData() {
    var synced = readJsonFile(DEVICES_FILE, {});
    var savedCard = readJsonFile(CARD_FILE, null);
    return {
        devices: Object.keys(synced).map(function (id) { return Object.assign({ deviceId: id }, synced[id]); }),
        knocks: readJsonFile(KNOCKS_FILE, []),
        cards: savedCard ? [savedCard] : [],
        cardActivity: readJsonFile(SCANS_FILE, []),
        notifications: notifications.list().items
    };
}

function readJsonFile(filePath, fallback) {
    try { return JSON.parse(fs.readFileSync(filePath, 'utf8')); }
    catch (e) { return fallback; }
}

function writeJsonFile(filePath, data) {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

async function googleJson(url, ms, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ms);
    try {
        const response = await fetch(url, {
            method: body ? 'POST' : 'GET',
            signal: controller.signal,
            headers: body ? { 'Content-Type': 'application/json' } : undefined,
            body: body ? JSON.stringify(body) : undefined
        });
        const text = await response.text();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch (error) { parsed = null; }
        return { status: response.status, ok: response.ok, body: parsed };
    } catch (error) {
        return { status: 0, ok: false, body: null, error: String((error && error.message) || error) };
    }
}

// Google's roof data: usable roof area, how many panels fit, and how much sun it gets.
async function solarRoofData(lat, lng) {
    // additionalInsights=DETECTED_ARRAYS asks Google's Solar API to report whether solar
    // panels are already installed on this roof — the "Detected Arrays" feature. The
    // detectionStatus tells us directly (ARRAYS_DETECTED / NO_ARRAYS_DETECTED / DATA_UNAVAILABLE),
    // so the scan page can flag houses with solar from the roof data itself.
    const url = 'https://solar.googleapis.com/v1/buildingInsights:findClosest'
        + '?location.latitude=' + lat + '&location.longitude=' + lng
        + '&requiredQuality=HIGH&additionalInsights=DETECTED_ARRAYS'
        + '&key=' + encodeURIComponent(SOLAR_API_KEY);
    const result = await googleJson(url, 20000);
    if (result.status === 404) {
        return { available: false, reason: 'Google has no roof data for this address.' };
    }
    if (!result.ok || !result.body) {
        return { available: false, reason: 'The roof lookup failed (' + result.status + ').' };
    }
    const potential = result.body.solarPotential || {};
    const roof = potential.wholeRoofStats || null;
    const panels = typeof potential.maxArrayPanelsCount === 'number' ? potential.maxArrayPanelsCount : null;
    const watts = typeof potential.panelCapacityWatts === 'number' ? potential.panelCapacityWatts : null;
    // Where Google would put each panel, so the roof design page can draw the layout on the roof
    // itself. Only the centre and the orientation are needed to place a panel; the panel's own
    // size travels once, below.
    const layout = (Array.isArray(potential.solarPanels) ? potential.solarPanels : [])
        .filter((panel) => panel && panel.center
        && typeof panel.center.latitude === 'number' && typeof panel.center.longitude === 'number')
        .slice(0, 240)
        .map((panel) => ({
        lat: Math.round(panel.center.latitude * 1000000) / 1000000,
        lng: Math.round(panel.center.longitude * 1000000) / 1000000,
        portrait: panel.orientation === 'PORTRAIT'
    }));
    // Google's Detected Arrays: the roof-data signal for existing solar. detectionStatus is
    // DETECTION_STATUS_ARRAYS_DETECTED, DETECTION_STATUS_NO_ARRAYS_DETECTED or
    // DETECTION_STATUS_DATA_UNAVAILABLE. arrays holds the panel polygons when detected.
    const detected = result.body.detectedArrays || null;
    let detectionStatus = null;
    let arrayCount = 0;
    let captureDate = null;
    if (detected) {
        detectionStatus = detected.detectionStatus || null;
        arrayCount = Array.isArray(detected.arrays) ? detected.arrays.length : 0;
        if (detected.latestCaptureDate) {
            captureDate = (detected.latestCaptureDate.year || '')
                + '-' + String(detected.latestCaptureDate.month || '').padStart(2, '0')
                + '-' + String(detected.latestCaptureDate.day || '').padStart(2, '0');
        }
    }
    return {
        available: true,
        center: result.body.center || null,
        imageryQuality: result.body.imageryQuality || null,
        roofAreaM2: roof && roof.areaMeters2 ? Math.round(roof.areaMeters2) : null,
        maxPanels: panels,
        sunshineHours: typeof potential.maxSunshineHoursPerYear === 'number' ? potential.maxSunshineHoursPerYear : null,
        capacityKw: panels && watts ? Math.round(panels * watts / 100) / 10 : null,
        panels: layout,
        panelWidthMeters: typeof potential.panelWidthMeters === 'number' ? potential.panelWidthMeters : null,
        panelHeightMeters: typeof potential.panelHeightMeters === 'number' ? potential.panelHeightMeters : null,
        detectedArrays: detected ? {
            status: detectionStatus,
            arrayCount: arrayCount,
            captureDate: captureDate
        } : null
    };
}

// Scan a neighbourhood: generate a grid of probe points within a radius around a
// centre, ask Google's Solar API for the closest building at each point, then
// deduplicate by building centre so each unique roof appears once. Returns a
// list of buildings with their detected-arrays verdict from Google's roof data.
async function scanArea(lat, lng, radiusMeters) {
    // Generate a grid of points covering the circle. Spacing is ~100m so each
    // probe finds a different building; buildingInsights:findClosest returns the
    // nearest roof, so a coarse grid still finds plenty of unique buildings.
    const latDeg = radiusMeters / 111000;
    const lngDeg = radiusMeters / (111000 * Math.cos(lat * Math.PI / 180));
    const points = [];
    for (let i = -1; i <= 1; i += 1 / 2) {
        for (let j = -1; j <= 1; j += 1 / 2) {
            const dLat = i * latDeg;
            const dLng = j * lngDeg;
            // Keep only points inside the circle.
            const dist = Math.sqrt(dLat * dLat + dLng * dLng);
            if (dist <= 1) {
                points.push({ lat: lat + dLat, lng: lng + dLng });
            }
        }
    }
    // Fetch roof data for each probe point with limited concurrency.
    const concurrency = 5;
    const rawResults = [];
    for (let i = 0; i < points.length; i += concurrency) {
        const batch = points.slice(i, i + concurrency);
        const batchResults = await Promise.all(batch.map(p => solarRoofData(p.lat, p.lng)));
        rawResults.push(...batchResults);
    }
    // Deduplicate by building centre (rounded to ~1m).
    const seen = new Set();
    const buildings = [];
    for (const r of rawResults) {
        if (!r.available || !r.center) { continue; }
        const key = r.center.latitude.toFixed(5) + ',' + r.center.longitude.toFixed(5);
        if (seen.has(key)) { continue; }
        seen.add(key);
        const detected = r.detectedArrays;
        let hasSolar = null;
        let summary = '';
        if (detected && detected.status === 'DETECTION_STATUS_ARRAYS_DETECTED') {
            hasSolar = true;
            summary = 'Google roof data detected ' + (detected.arrayCount || 1)
                + ' existing solar array' + (detected.arrayCount > 1 ? 's' : '') + ' on this roof.';
        } else if (detected && detected.status === 'DETECTION_STATUS_NO_ARRAYS_DETECTED') {
            hasSolar = false;
            summary = 'Google roof data confirms no solar panels are installed on this roof.';
        } else {
            hasSolar = null;
            summary = 'Google has not analysed this roof for existing solar arrays yet.';
        }
        buildings.push({
            lat: r.center.latitude,
            lng: r.center.longitude,
            hasSolar: hasSolar,
            summary: summary,
            roof: {
                available: true,
                roofAreaM2: r.roofAreaM2,
                maxPanels: r.maxPanels,
                sunshineHours: r.sunshineHours,
                capacityKw: r.capacityKw,
                detectedArrays: r.detectedArrays
            }
        });
    }
    return buildings;
}

// A top-down satellite tile of the roof, so the AI can actually look at the roof.
async function satelliteTile(lat, lng) {
    const url = 'https://maps.googleapis.com/maps/api/staticmap?center=' + lat + ',' + lng
        + '&zoom=20&size=512x512&maptype=satellite&key=' + encodeURIComponent(SOLAR_API_KEY);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20000);
    try {
        const response = await fetch(url, { signal: controller.signal });
        const type = response.headers.get('content-type') || '';
        if (!response.ok || type.indexOf('image/') !== 0) {
            return null;
        }
        const buffer = Buffer.from(await response.arrayBuffer());
        if (!buffer.length || buffer.length > 4 * 1024 * 1024) {
            return null;
        }
        return { mime: type.split(';')[0], data: buffer.toString('base64') };
    } catch (error) {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

// Ask the model whether panels are already on this roof.
async function aiPanelCheck(lat, lng, roof) {
    const tile = await satelliteTile(lat, lng);
    if (!tile) {
        return { hasSolar: null, confidence: null, summary: 'No satellite image for this address, so the AI check was skipped.' };
    }
    const context = roof && roof.available && roof.roofAreaM2
        ? ' Google roof data for this house: about ' + roof.roofAreaM2 + ' m2 of roof, room for up to ' + roof.maxPanels + ' panels.'
        : '';
    const prompt = 'You are a solar sales assistant. The image is a top-down satellite view of one house, centred on its roof.'
        + context
        + ' Decide whether solar panels are already installed on that roof.'
        + ' Panels look like regular dark rectangles in neat rows; skylights, vents and plain shingles do not count.'
        + ' Reply with JSON only and no prose: {"hasSolar": true or false, "confidence": 0 to 1, "summary": "one short sentence"}';
    const result = await googleJson(
        'https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent?key=' + encodeURIComponent(GEMINI_API_KEY),
        25000,
        {
            contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: tile.mime, data: tile.data } }] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json' }
        }
    );
    const parts = result.body && result.body.candidates && result.body.candidates[0]
        && result.body.candidates[0].content ? result.body.candidates[0].content.parts : null;
    const text = parts && parts[0] ? parts[0].text : '';
    let verdict = null;
    try { verdict = JSON.parse(text); } catch (error) { verdict = null; }
    if (!verdict || typeof verdict.hasSolar !== 'boolean') {
        return { hasSolar: null, confidence: null, summary: 'The AI could not read this roof.' };
    }
    return {
        hasSolar: verdict.hasSolar,
        confidence: typeof verdict.confidence === 'number' ? verdict.confidence : null,
        summary: String(verdict.summary || '').slice(0, 220)
    };
}

// One scan = Google's roof data plus the AI verdict on existing panels.
async function roofScan(lat, lng) {
    if (!SOLAR_API_KEY) {
        return {
            ok: false,
            code: 'not_configured',
            message: 'Add a Google Cloud key with the Solar API and Static Maps enabled to turn the roof scan on.'
        };
    }
    const cacheKey = lat.toFixed(5) + ',' + lng.toFixed(5);
    if (scanCache.has(cacheKey)) {
        return scanCache.get(cacheKey);
    }
    const roof = await solarRoofData(lat, lng);
    // Google's Detected Arrays is the primary signal: Google's roof data itself says
    // whether panels are already up. The AI satellite check is a fallback for when
    // the detection status is unavailable (Google hasn't analysed that roof yet).
    let hasSolar = null;
    let confidence = null;
    let summary = '';
    const detected = roof && roof.available && roof.detectedArrays ? roof.detectedArrays : null;
    if (detected && detected.status === 'DETECTION_STATUS_ARRAYS_DETECTED') {
        hasSolar = true;
        confidence = 0.95;
        summary = 'Google roof data detected ' + (detected.arrayCount || 1)
            + ' existing solar array' + (detected.arrayCount > 1 ? 's' : '') + ' on this roof.';
    } else if (detected && detected.status === 'DETECTION_STATUS_NO_ARRAYS_DETECTED') {
        hasSolar = false;
        confidence = 0.95;
        summary = 'Google roof data confirms no solar panels are installed on this roof.';
    } else {
        // Detection unavailable (or roof data missing the detectedArrays field) —
        // fall back to the AI satellite-image check.
        const ai = GEMINI_API_KEY
            ? await aiPanelCheck(lat, lng, roof)
            : { hasSolar: null, confidence: null, summary: 'Add an AI key so the roof can be checked for existing panels.' };
        hasSolar = ai.hasSolar;
        confidence = ai.confidence;
        summary = ai.summary;
    }
    const payload = {
        ok: true,
        hasSolar: hasSolar,
        confidence: confidence,
        summary: summary,
        roof: roof,
        aiConfigured: !!GEMINI_API_KEY,
        solarConfigured: true
    };
    scanCache.set(cacheKey, payload);
    return payload;
}

// ---- Volt 360 AI Assistant: the answers behind the floating chat bubble ----
// The helper is a Gemini model with a solar-sales system prompt. GEMINI_API_KEY is
// optional and not required at boot: without it the chat still opens and the reply says
// it is not connected yet, the same way the scan page handles its AI half.
const ASSIST_PROMPT = [
    'You are Volt 360 AI Assistant, the AI helper inside Solar360, a solar-installation sales app',
    'used by a sales owner and their field agents.',
    'Help with qualifying prospects, site-visit prep, system sizing (kW against the customer\'s',
    'electric bill), common objections, follow-ups, and which deals to chase next.',
    'Answer in short, practical plain text: two to five sentences, no markdown headings or bullets.',
    'If a question is unrelated to solar sales, answer briefly and steer back to the pipeline.'
].join(' ');

function readJsonBody(req, limit) {
    if (req.body !== undefined) {
        try {
            const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8')
                : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
            return Promise.resolve(Buffer.byteLength(raw) <= limit ? JSON.parse(raw) : null);
        } catch { return Promise.resolve(null); }
    }
    return new Promise((resolve) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                resolve(null);
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            try {
                resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
            } catch (error) {
                resolve(null);
            }
        });
        req.on('error', () => resolve(null));
    });
}

// The raw bytes of one upload, for the routes that need the file itself (the bill reader).
function readRawBody(req, limit) {
    return new Promise((resolve) => {
        let size = 0;
        const chunks = [];
        req.on('data', (chunk) => {
            size += chunk.length;
            if (size > limit) {
                resolve(null);
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolve(Buffer.concat(chunks)));
        req.on('error', () => resolve(null));
    });
}

async function assistantReply(messages) {
    if (!GEMINI_API_KEY) {
        return {
            ok: false,
            code: 'not_configured',
            message: 'The assistant is not connected yet. Add a Google AI (Gemini) key and it can answer right away.'
        };
    }
    const contents = messages.map((message) => ({
        role: message.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: String(message.text || '').slice(0, 2000) }]
    }));
    const result = await googleJson(
        'https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent?key=' + encodeURIComponent(GEMINI_API_KEY),
        25000,
        {
            contents: contents,
            systemInstruction: { parts: [{ text: ASSIST_PROMPT }] },
            generationConfig: { temperature: 0.6, maxOutputTokens: 512 }
        }
    );
    const parts = result.body && result.body.candidates && result.body.candidates[0]
        && result.body.candidates[0].content ? result.body.candidates[0].content.parts : null;
    const reply = parts && parts[0] && parts[0].text ? String(parts[0].text).trim() : '';
    if (!reply) {
        return { ok: false, code: 'no_answer', message: 'The assistant could not answer just now. Please try again.' };
    }
    return { ok: true, reply: reply };
}

// ---- Utility bill analysis: read the customer's real usage off their own bill ----
// The rep hands over the customer's latest electricity bill (a photo or a PDF) and the AI reads
// the monthly usage and the amount due from it, so the savings calculator works off the numbers
// the customer actually pays instead of a guess.
const BILL_MIME = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.webp': 'image/webp',
    '.gif': 'image/gif',
    '.pdf': 'application/pdf'
};

async function analyzeBill(buffer, mime) {
    if (!GEMINI_API_KEY) {
        return {
            ok: false,
            code: 'not_configured',
            message: 'Add a Google AI (Gemini) key and the bill can be read automatically. Enter the usage and the amount by hand for now.'
        };
    }
    const prompt = 'You are reading one residential electricity bill for a solar sales rep.'
        + ' Read the current monthly usage and the amount due from the document or the photo.'
        + ' Reply with JSON only and no prose: {"usageKwh": number or null,'
        + ' "amountDue": number or null, "periodDays": number or null, "utility": "the utility name or an empty string"}.'
        + ' usageKwh is the billed electricity in kWh for the period; amountDue is the current charges in US dollars.';
    const result = await googleJson(
        'https://generativelanguage.googleapis.com/v1beta/models/' + GEMINI_MODEL + ':generateContent?key=' + encodeURIComponent(GEMINI_API_KEY),
        30000,
        {
            contents: [{ parts: [{ text: prompt }, { inline_data: { mime_type: mime, data: buffer.toString('base64') } }] }],
            generationConfig: { temperature: 0, responseMimeType: 'application/json' }
        }
    );
    const parts = result.body && result.body.candidates && result.body.candidates[0]
        && result.body.candidates[0].content ? result.body.candidates[0].content.parts : null;
    const text = parts && parts[0] ? parts[0].text : '';
    let read = null;
    try { read = JSON.parse(text); } catch (error) { read = null; }
    const usage = read && typeof read.usageKwh === 'number' && read.usageKwh > 0 ? Math.round(read.usageKwh) : null;
    const amount = read && typeof read.amountDue === 'number' && read.amountDue > 0 ? Math.round(read.amountDue * 100) / 100 : null;
    if (!usage && !amount) {
        return { ok: false, code: 'no_usage', message: 'The bill could not be read. Enter the usage and the amount by hand.' };
    }
    return {
        ok: true,
        usageKwh: usage,
        amountDue: amount,
        periodDays: read && typeof read.periodDays === 'number' ? Math.round(read.periodDays) : null,
        utility: read && read.utility ? String(read.utility).slice(0, 60) : ''
    };
}

// Look up approximate location from the visitor's IP address using ip-api.com (free, no key).
async function ipLocation(ip) {
    if (!ip || ip === '127.0.0.1' || ip.startsWith('10.') || ip.startsWith('172.') || ip.startsWith('192.168.')) {
        return '';
    }
    try {
        var controller = new AbortController();
        var timer = setTimeout(function () { controller.abort(); }, 4000);
        var resp = await fetch('http://ip-api.com/json/' + ip + '?fields=city,regionName,country', { signal: controller.signal });
        clearTimeout(timer);
        var data = await resp.json();
        if (data && (data.city || data.regionName)) {
            return [data.city, data.regionName, data.country].filter(Boolean).join(', ');
        }
    } catch (e) { /* non-blocking */ }
    return '';
}

// ---- Regrid parcels: nationwide parcel, owner and zoning data for the map ----
// The token is server-side only and travels as a Bearer header, never in a URL the
// browser can see. REGRID_API_BASE exists so the endpoint can be pointed at a test
// double (or a proxy) instead of the live Regrid service.
const REGRID_TOKEN = process.env.REGRID_API_TOKEN || '';
const REGRID_API_BASE = process.env.REGRID_API_BASE || 'https://app.regrid.com';
const PARCEL_CACHE_MS = 10 * 60 * 1000;
const parcelCache = new Map();

// Regrid returns GeoJSON; the map only needs the attribute pin plus its centroid.
function regridParcel(feature) {
    const props = (feature && feature.properties) || {};
    const fields = props.fields || {};
    const lat = Number(fields.lat);
    const lng = Number(fields.lon);
    if (!isFinite(lat) || !isFinite(lng)) {
        return null;
    }
    const acreage = Number(fields.ll_gisacre || fields.gisacre || 0);
    return {
        id: fields.ll_uuid || fields.path || '',
        address: props.headline || fields.address || fields.saddno + ' ' + fields.saddstr || '',
        owner: fields.owner || '',
        acreage: acreage > 0 ? Number(acreage.toFixed(2)) : null,
        parcelNumber: fields.parcelnumb || '',
        landUse: fields.usedesc || fields.lbcs_activity_desc || '',
        zoning: fields.zoning_description || fields.zoning || '',
        yearBuilt: fields.yearbuilt ? Number(fields.yearbuilt) : null,
        city: fields.scity || fields.city || '',
        state: fields.state2 || '',
        county: fields.county || '',
        path: fields.path || '',
        lat,
        lng
    };
}

// Which token is loaded, without exposing it: a SHA-256 prefix plus the JWT's expiry
// and whether Regrid issued it as a sandbox token. A sandbox token ("sb" capability)
// carries only a handful of counties - the one in use answers in Dallas County, TX
// and nowhere else, Cincinnati / Hamilton County, OH included.
function regridTokenInfo(token) {
    const info = { present: !!token, length: token.length, fingerprint: '', expires: null, sandbox: false };
    if (!token) {
        return info;
    }
    info.fingerprint = crypto.createHash('sha256').update(token).digest('hex').slice(0, 12);
    const parts = token.split('.');
    if (parts.length === 3) {
        try {
            const claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
            if (claims.exp) {
                info.expires = new Date(claims.exp * 1000).toISOString();
            }
            info.sandbox = String(claims.cap || '').split(':').indexOf('sb') !== -1;
        } catch (error) {
            // Opaque token - the fingerprint alone still tells us which one is loaded.
        }
    }
    return info;
}
const REGRID_TOKEN_INFO = regridTokenInfo(REGRID_TOKEN);

// Diagnostic logging for parcel lookups. Never logs the token or request headers -
// only the query (lat/lon/radius), Regrid's status and a short body excerpt, so an
// empty answer can be traced to "token does not cover this county" or a bad query.
function regridLog(level, event, detail) {
    const line = '[regrid] ' + event + (detail ? ' ' + JSON.stringify(detail) : '');
    if (level === 'warn') {
        console.warn(line);
    } else {
        console.log(line);
    }
}

// A bounded, single-line snippet of Regrid's raw answer for the log.
function regridSnippet(text) {
    return String(text || '').replace(/\s+/g, ' ').slice(0, 300);
}

async function regridParcelsNear(lat, lng, radius, limit) {
    const key = [lat.toFixed(4), lng.toFixed(4), radius, limit].join('|');
    const cached = parcelCache.get(key);
    if (cached && Date.now() - cached.at < PARCEL_CACHE_MS) {
        regridLog('info', 'cache hit', {
            lat, lng, radius, limit,
            parcels: (cached.payload.parcels || []).length,
            ageSeconds: Math.round((Date.now() - cached.at) / 1000)
        });
        return cached.payload;
    }
    const url = new URL('/api/v2/parcels/point', REGRID_API_BASE);
    url.searchParams.set('lat', String(lat));
    url.searchParams.set('lon', String(lng));
    url.searchParams.set('radius', String(radius));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('return_geometry', 'false');
    regridLog('info', 'lookup', {
        host: url.host,
        path: url.pathname,
        lat,
        lng,
        radius,
        limit,
        token: REGRID_TOKEN_INFO.fingerprint,
        sandbox: REGRID_TOKEN_INFO.sandbox,
        tokenExpires: REGRID_TOKEN_INFO.expires
    });
    const startedAt = Date.now();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    let response;
    try {
        response = await fetch(url, {
            signal: controller.signal,
            headers: { accept: 'application/json', authorization: 'Bearer ' + REGRID_TOKEN }
        });
    } catch (error) {
        clearTimeout(timer);
        regridLog('warn', 'request failed', {
            lat, lng, radius, ms: Date.now() - startedAt,
            error: String((error && error.message) || error),
            aborted: !!(error && error.name === 'AbortError')
        });
        return { ok: false, message: 'Regrid did not answer the parcel lookup.' };
    }
    clearTimeout(timer);
    if (response.status === 401 || response.status === 403) {
        const rejected = regridSnippet(await response.text().catch(() => ''));
        regridLog('warn', 'token rejected', { lat, lng, status: response.status, body: rejected });
        return { ok: false, message: 'Regrid rejected the API token - check REGRID_API_TOKEN.' };
    }
    if (!response.ok) {
        const failed = regridSnippet(await response.text().catch(() => ''));
        regridLog('warn', 'non-ok answer', {
            lat, lng, status: response.status, ms: Date.now() - startedAt, body: failed
        });
        return { ok: false, message: 'Regrid answered ' + response.status + ' for the parcel lookup.' };
    }
    const body = await response.json().catch(() => null);
    const features = (body && body.parcels && body.parcels.features) || [];
    const parcels = features.map(regridParcel).filter(Boolean);
    const payload = { ok: true, parcels };
    if (!parcels.length) {
        // The interesting case: Regrid answered 200 but nothing came back. Log the
        // shape of the answer (feature count, top-level keys, any message/meta) and
        // the raw snippet so "no coverage" is distinguishable from "bad query".
        const unusable = features.length - parcels.length;
        regridLog('warn', 'empty result', {
            lat,
            lng,
            radius,
            limit,
            status: response.status,
            ms: Date.now() - startedAt,
            features: features.length,
            unusableFeatures: unusable > 0 ? unusable : undefined,
            bodyKeys: body && typeof body === 'object' ? Object.keys(body) : null,
            parcelsKeys: body && body.parcels && typeof body.parcels === 'object' ? Object.keys(body.parcels) : null,
            message: body && (body.message || body.error || body.detail) || undefined,
            meta: body && body.meta ? body.meta : undefined,
            body: regridSnippet(JSON.stringify(body))
        });
    } else {
        regridLog('info', 'result', {
            lat, lng, radius, limit, status: response.status,
            ms: Date.now() - startedAt, parcels: parcels.length
        });
    }
    parcelCache.set(key, { at: Date.now(), payload });
    return payload;
}

// Extract the visitor's real IP from nginx proxy headers.
function clientIp(req) {
    return req.headers['x-real-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '';
}

function sendJson(res, status, payload) {
    const body = JSON.stringify(payload);
    res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body)
    });
    res.end(body);
}

// The client POSTs the raw file bytes with the original name in ?name=
function storeFile(req, res, name) {
    const original = path.basename(name || 'file');
    const safe = original.replace(/[^a-zA-Z0-9._-]/g, '_');
    const stored = Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '-' + safe;
    const out = fs.createWriteStream(path.join(DATA_DIR, stored));
    let size = 0;

    req.on('data', (chunk) => { size += chunk.length; });
    req.on('error', () => sendJson(res, 500, { error: 'upload failed' }));
    out.on('error', () => sendJson(res, 500, { error: 'could not store file' }));
    out.on('finish', () => sendJson(res, 200, { name: original, url: '/uploads/' + stored, size }));
    req.pipe(out);
}

function serveFile(res, fileName) {
    const file = path.join(DATA_DIR, path.basename(fileName));
    fs.readFile(file, (err, data) => {
        if (err) {
            sendJson(res, 404, { error: 'not found' });
            return;
        }
        res.writeHead(200, {
            'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream',
            'Content-Length': data.length
        });
        res.end(data);
    });
}

function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/api/health') {
        sendJson(res, 200, { ok: true });
        return;
    }
    // Front-end runtime config. The Google Maps browser key is restricted by HTTP
    // referrer in Google Cloud, so handing it to the client is expected.
    if (req.method === 'GET' && url.pathname === '/api/config') {
        sendJson(res, 200, { googleMapsApiKey: process.env.GOOGLE_MAPS_API_KEY || '' });
        return;
    }
    // What the scan page needs to tell the user which half is missing.
    if (req.method === 'GET' && url.pathname === '/api/solar/status') {
        sendJson(res, 200, { solarConfigured: !!SOLAR_API_KEY, aiConfigured: !!GEMINI_API_KEY });
        return;
    }
    // Roof scan for one house: Google's roof data + whether panels are already up there.
    if (req.method === 'GET' && url.pathname === '/api/solar/scan') {
        const lat = Number(url.searchParams.get('lat'));
        const lng = Number(url.searchParams.get('lng'));
        if (!isFinite(lat) || !isFinite(lng)) {
            sendJson(res, 400, { ok: false, code: 'bad_request', message: 'lat and lng are required.' });
            return;
        }
        roofScan(lat, lng)
            .then(payload => sendJson(res, 200, payload))
            .catch(error => sendJson(res, 500, { ok: false, code: 'scan_failed', message: String((error && error.message) || error) }));
        return;
    }
    // Geocode an address so the scan page can search by location.
    if (req.method === 'GET' && url.pathname === '/api/solar/geocode') {
        const address = (url.searchParams.get('address') || '').trim();
        if (!address) {
            sendJson(res, 400, { ok: false, message: 'An address is required.' });
            return;
        }
        if (!SOLAR_API_KEY) {
            sendJson(res, 200, { ok: false, message: 'Google Maps key is not set.' });
            return;
        }
        const geoUrl = 'https://maps.googleapis.com/maps/api/geocode/json?address='
            + encodeURIComponent(address) + '&key=' + encodeURIComponent(SOLAR_API_KEY);
        googleJson(geoUrl, 15000)
            .then(result => {
                if (!result.ok || !result.body || result.body.status !== 'OK') {
                    sendJson(res, 200, { ok: false, message: 'Could not find that address.' });
                    return;
                }
                const loc = result.body.results[0].geometry.location;
                sendJson(res, 200, { ok: true, lat: loc.lat, lng: loc.lng, formatted: result.body.results[0].formatted_address || '' });
            })
            .catch(() => sendJson(res, 200, { ok: false, message: 'Could not reach the geocode service.' }));
        return;
    }
    // Area scan: find all unique buildings around a centre and check each for solar.
    if (req.method === 'GET' && url.pathname === '/api/solar/scan-area') {
        const lat = Number(url.searchParams.get('lat'));
        const lng = Number(url.searchParams.get('lng'));
        if (!isFinite(lat) || !isFinite(lng)) {
            sendJson(res, 400, { ok: false, code: 'bad_request', message: 'lat and lng are required.' });
            return;
        }
        // Radius in meters, clamped to 200–1600 (about 1/8 mile to 1 mile).
        const radius = Math.min(Math.max(Math.round(Number(url.searchParams.get('radius')) || 400), 200), 1600);
        if (!SOLAR_API_KEY) {
            sendJson(res, 200, { ok: false, code: 'not_configured', message: 'Google Solar API key is not set.' });
            return;
        }
        scanArea(lat, lng, radius)
            .then(buildings => sendJson(res, 200, { ok: true, center: { lat, lng }, radius: radius, buildings: buildings }))
            .catch(error => sendJson(res, 500, { ok: false, code: 'scan_failed', message: String((error && error.message) || error) }));
        return;
    }
    // Whether the map can show Regrid parcel pins.
    if (req.method === 'GET' && url.pathname === '/api/regrid/status') {
        sendJson(res, 200, { configured: !!REGRID_TOKEN });
        return;
    }
    // Parcels around the middle of the map view, one pin per parcel.
    if (req.method === 'GET' && url.pathname === '/api/regrid/parcels') {
        if (!REGRID_TOKEN) {
            sendJson(res, 200, {
                configured: false,
                parcels: [],
                message: 'Regrid isn\'t connected yet - add your Regrid API token to show parcel pins.'
            });
            return;
        }
        const lat = Number(url.searchParams.get('lat'));
        const lng = Number(url.searchParams.get('lng'));
        if (!isFinite(lat) || !isFinite(lng)) {
            sendJson(res, 400, { configured: true, parcels: [], message: 'lat and lng are required.' });
            return;
        }
        // Regrid rejects a lookup whose search area is over 386 square miles, so the
        // radius is capped at 16 km (radius ~ 310 sq mi) to keep wide map views valid.
        const radius = Math.min(Math.max(Math.round(Number(url.searchParams.get('radius')) || 800), 50), 16000);
        const limit = Math.min(Math.max(Math.round(Number(url.searchParams.get('limit')) || 50), 1), 200);
        regridParcelsNear(lat, lng, radius, limit)
            .then(payload => {
                // Always 200: the map reads the body, and a non-2xx would make the
                // browser client report a generic "could not reach" instead of this message.
                const parcels = payload.parcels || [];
                sendJson(res, 200, {
                    configured: true,
                    parcels: parcels,
                    // An empty answer is usually a token that does not cover this county
                    // (Regrid's trial token only covers a handful), so say that instead of
                    // leaving the map with a bare "no parcels" line.
                    message: payload.message || (parcels.length ? '' :
                        'No Regrid parcels in this view - if this area should have parcel data, your Regrid token may not cover this county.'),
                    count: parcels.length
                });
            })
            .catch(error => sendJson(res, 500, {
                configured: true,
                parcels: [],
                message: String((error && error.message) || error)
            }));
        return;
    }
    // Volt 360 AI Assistant: one turn of the floating chat bubble's conversation.
    if (req.method === 'POST' && url.pathname === '/api/chat') {
        readJsonBody(req, 64 * 1024).then((body) => {
            const list = body && Array.isArray(body.messages) ? body.messages.slice(-16) : [];
            if (!list.length) {
                sendJson(res, 400, { ok: false, code: 'bad_request', message: 'A message is required.' });
                return;
            }
            assistantReply(list)
                .then((payload) => sendJson(res, 200, payload))
                .catch((error) => sendJson(res, 500, { ok: false, code: 'chat_failed', message: String((error && error.message) || error) }));
        });
        return;
    }
    // Utility bill: store the file and read the customer's usage out of it.
    if (req.method === 'POST' && url.pathname === '/api/bill/analyze') {
        readRawBody(req, 12 * 1024 * 1024).then((buffer) => {
            if (!buffer || !buffer.length) {
                sendJson(res, 400, { ok: false, code: 'bad_request', message: 'A bill file is required.' });
                return;
            }
            const original = path.basename(url.searchParams.get('name') || 'bill');
            const safe = original.replace(/[^a-zA-Z0-9._-]/g, '_');
            const stored = Date.now() + '-' + Math.random().toString(36).slice(2, 8) + '-' + safe;
            try {
                fs.writeFileSync(path.join(DATA_DIR, stored), buffer);
            }
            catch (error) {
                sendJson(res, 500, { ok: false, code: 'store_failed', message: 'The bill could not be saved.' });
                return;
            }
            const header = String(req.headers['content-type'] || '').split(';')[0];
            const mime = BILL_MIME[path.extname(original).toLowerCase()]
                || (header.indexOf('image/') === 0 ? header : 'application/pdf');
            const file = { name: original, url: '/uploads/' + stored, size: buffer.length };
            analyzeBill(buffer, mime)
                .then((read) => sendJson(res, 200, Object.assign({ file: file }, read)))
                .catch((error) => sendJson(res, 500, { ok: false, code: 'bill_failed', message: String((error && error.message) || error) }));
        });
        return;
    }
    if (req.method === 'POST' && url.pathname === '/api/uploads') {
        storeFile(req, res, url.searchParams.get('name'));
        return;
    }
    if (req.method === 'GET' && url.pathname.startsWith('/uploads/')) {
        serveFile(res, decodeURIComponent(url.pathname.slice('/uploads/'.length)));
        return;
    }
    // ---- Team knocks (Follow-ups leaderboard) ----
    // This week's knocks per rep, ranked.
    if (req.method === 'GET' && url.pathname === '/api/knocks') {
        sendJson(res, 200, knockLeaderboard());
        return;
    }
    // ---- Voltage feed: devices send their records, the Voltage app reads them all ----
    if (req.method === 'POST' && url.pathname === '/api/sync') {
        readJsonBody(req, voltage.MAX_SYNC_BYTES).then(function (body) {
            var id = String((body && body.deviceId) || '');
            if (!/^device_[a-f0-9]{24}$/.test(id)) { sendJson(res, 400, { ok: false, message: 'Invalid sync.' }); return; }
            var devices = readJsonFile(DEVICES_FILE, {});
            devices[id] = voltage.mergeDevice(devices[id], body);
            writeJsonFile(DEVICES_FILE, devices);
            sendJson(res, 200, { ok: true });
        });
        return;
    }
    if (req.method === 'GET' && url.pathname === '/api/export') {
        var refusal = voltage.denied(req);
        if (refusal) { sendJson(res, refusal.status, refusal.body); return; }
        sendJson(res, 200, voltage.buildExport(voltageData()));
        return;
    }
    // ---- Integration API: another app's server reads and writes approved records ----
    if (integration.matches(url.pathname)) {
        integration.handle({
            method: req.method, route: url.pathname, query: url.searchParams, headers: req.headers, store: integrationStore,
            limited: function () { return false; },
            readBody: function (max) {
                if (!/application\/json/i.test(req.headers['content-type'] || '')) { return Promise.reject({ status: 415 }); }
                if (Number(req.headers['content-length']) > max) { return Promise.reject({ status: 413 }); }
                return readJsonBody(req, max).then(function (body) {
                    if (!body) { throw new SyntaxError('Invalid JSON.'); }
                    return body;
                });
            }
        }).then(function (answer) { sendJson(res, answer.status, answer.body); });
        return;
    }
    // Log one knock for a rep, then answer with the refreshed leaderboard.
    if (req.method === 'POST' && url.pathname === '/api/knocks') {
        readJsonBody(req, 8 * 1024).then(function (body) {
            var rep = String((body && body.rep) || '').trim().slice(0, 60);
            if (!rep) {
                sendJson(res, 400, { ok: false, message: 'A rep name is required.' });
                return;
            }
            // Keep the device's own time (a knock queued offline keeps its hour), but
            // never accept one outside the retention window.
            var cut = Date.now() - KNOCK_RETENTION_DAYS * DAY_MS;
            var at = Date.parse(body && body.at);
            var id = String((body && body.id) || '').slice(0, 60);
            // A knock keeps its id, so re-posting one (a check-in whose disposition then
            // changes its outcome) updates that door instead of counting it twice.
            var entries = readJsonFile(KNOCKS_FILE, []).filter(function (entry) {
                var when = Date.parse(entry && entry.at);
                return isFinite(when) && when >= cut && !(id && entry.id === id);
            });
            entries.push({
                id: id || 'knock_' + Date.now().toString(36),
                rep: rep,
                outcome: String((body && body.outcome) || '').slice(0, 40),
                at: new Date(isFinite(at) && at >= cut && at <= Date.now() ? at : Date.now()).toISOString()
            });
            writeJsonFile(KNOCKS_FILE, entries);
            // Alert the team owner that a rep logged a door-knock.
            notifications.add('knock', 'New door-knock logged',
                rep + ' logged a knock (' + String((body && body.outcome) || '') + ').',
                { rep: rep, outcome: String((body && body.outcome) || '') });
            sendJson(res, 200, Object.assign({ ok: true }, knockLeaderboard()));
        });
        return;
    }
    // ---- Digital Business Card ----
    // Get the owner's card data.
    if (req.method === 'GET' && url.pathname === '/api/card') {
        var card = readJsonFile(CARD_FILE, null);
        sendJson(res, 200, card || { name: '', title: '', phone: '', email: '', website: '', company: '', photo: '', tagline: '' });
        return;
    }
    // Save the owner's card data (create or update). Generates a stable card ID on first save.
    if (req.method === 'PUT' && url.pathname === '/api/card') {
        readJsonBody(req, 64 * 1024).then(function (body) {
            if (!body) { sendJson(res, 400, { ok: false, message: 'Invalid card data.' }); return; }
            var existing = readJsonFile(CARD_FILE, {});
            var card = {
                id: existing.id || 'card_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
                name: String(body.name || '').slice(0, 120),
                title: String(body.title || '').slice(0, 120),
                phone: String(body.phone || '').slice(0, 40),
                email: String(body.email || '').slice(0, 200),
                website: String(body.website || '').slice(0, 300),
                company: String(body.company || '').slice(0, 120),
                tagline: String(body.tagline || '').slice(0, 120),
                photo: String(body.photo || '').slice(0, 500),
                updatedAt: new Date().toISOString()
            };
            writeJsonFile(CARD_FILE, card);
            sendJson(res, 200, { ok: true, card: card });
        });
        return;
    }
    // Public card data (for QR code scans). Returns contact fields only, no internal IDs.
    if (req.method === 'GET' && url.pathname.startsWith('/api/card/public/')) {
        var cardId = decodeURIComponent(url.pathname.slice('/api/card/public/'.length));
        var card = readJsonFile(CARD_FILE, null);
        if (!card || card.id !== cardId) {
            sendJson(res, 404, { ok: false, message: 'Card not found.' });
            return;
        }
        sendJson(res, 200, {
            ok: true,
            name: card.name || '', title: card.title || '', phone: card.phone || '',
            email: card.email || '', website: card.website || '', company: card.company || '',
            tagline: card.tagline || '', photo: card.photo || ''
        });
        return;
    }
    // Record a scan and return card data for the public page to display.
    // The body may optionally carry the visitor's name, phone and address so the
    // owner knows who scanned, not just where and when.
    if (req.method === 'POST' && url.pathname.startsWith('/api/card/scan/')) {
        var cardId = decodeURIComponent(url.pathname.slice('/api/card/scan/'.length));
        var card = readJsonFile(CARD_FILE, null);
        if (!card || card.id !== cardId) {
            sendJson(res, 404, { ok: false, message: 'Card not found.' });
            return;
        }
        readJsonBody(req, 4096).then(function (body) {
            var scanName = String((body && body.name) || '').slice(0, 120);
            var scanPhone = String((body && body.phone) || '').slice(0, 40);
            var scanAddress = String((body && body.address) || '').slice(0, 300);
            var scanRecord = {
                cardId: cardId,
                at: new Date().toISOString(),
                name: scanName,
                phone: scanPhone,
                address: scanAddress,
                ua: String(req.headers['user-agent'] || '').slice(0, 300),
                ref: String(req.headers.referer || '').slice(0, 300),
                ip: clientIp(req),
                location: ''
            };
            var scans = readJsonFile(SCANS_FILE, []);
            scans.push(scanRecord);
            if (scans.length > 1000) scans.splice(0, scans.length - 1000);
            writeJsonFile(SCANS_FILE, scans);
            // Fire-and-forget: look up the visitor's location from their IP, then log to Sheets.
            if (sheets.isConfigured()) {
                ipLocation(scanRecord.ip).then(function (loc) {
                    if (loc) {
                        scanRecord.location = loc;
                        var fresh = readJsonFile(SCANS_FILE, []);
                        var idx = fresh.length - 1;
                        if (idx >= 0 && fresh[idx].at === scanRecord.at) { fresh[idx].location = loc; writeJsonFile(SCANS_FILE, fresh); }
                    }
                    sheets.logScan(scanRecord);
                }).catch(function () { sheets.logScan(scanRecord); });
            }
            // Notify the owner (email + in-app bell) that the QR card was scanned.
            // Include who (name, phone, address, device, IP, location) and when (timestamp).
            var uaInfo = sheets.parseUserAgent(scanRecord.ua);
            var deviceDesc = uaInfo.device + ' · ' + uaInfo.os + ' · ' + uaInfo.browser;
            var who = scanName || 'Someone';
            function scanMsg(where) {
                var msg = who + ' scanned your QR business card' + (where ? ' from ' + where : '') + ' on ' + deviceDesc + ' at ' + scanRecord.at + '.';
                if (scanPhone) { msg += ' Phone: ' + scanPhone + '.'; }
                if (scanAddress) { msg += ' Address: ' + scanAddress + '.'; }
                return msg;
            }
            var scanMeta = { name: scanName, phone: scanPhone, address: scanAddress, location: '', device: deviceDesc, ip: scanRecord.ip, scannedAt: scanRecord.at };
            ipLocation(scanRecord.ip).then(function (loc) {
                var where = loc || 'Unknown location';
                scanMeta.location = where;
                notifications.add('card_scan', 'Business card scanned', scanMsg(where), scanMeta);
            }).catch(function () {
                notifications.add('card_scan', 'Business card scanned', scanMsg(''), scanMeta);
            });
            sendJson(res, 200, {
                ok: true,
                name: card.name || '', title: card.title || '', phone: card.phone || '',
                email: card.email || '', website: card.website || '', company: card.company || '',
                tagline: card.tagline || '', photo: card.photo || '', updatedAt: card.updatedAt || ''
            });
        });
        return;
    }
    // Record a share event (when someone taps the Share button on the card).
    if (req.method === 'POST' && url.pathname.startsWith('/api/card/share/')) {
        var cardId = decodeURIComponent(url.pathname.slice('/api/card/share/'.length));
        var card = readJsonFile(CARD_FILE, null);
        if (!card || card.id !== cardId) {
            sendJson(res, 404, { ok: false, message: 'Card not found.' });
            return;
        }
        readJsonBody(req, 4096).then(function (body) {
            var shareRecord = {
                cardId: cardId,
                at: new Date().toISOString(),
                type: 'share',
                method: String((body && body.method) || '').slice(0, 40),
                ua: String(req.headers['user-agent'] || '').slice(0, 300),
                ref: String(req.headers.referer || '').slice(0, 300),
                ip: clientIp(req),
                location: ''
            };
            var scans = readJsonFile(SCANS_FILE, []);
            scans.push(shareRecord);
            if (scans.length > 1000) scans.splice(0, scans.length - 1000);
            writeJsonFile(SCANS_FILE, scans);
            // Fire-and-forget: look up location, then log to Google Sheets.
            if (sheets.isConfigured()) {
                ipLocation(shareRecord.ip).then(function (loc) {
                    if (loc) {
                        shareRecord.location = loc;
                        var fresh = readJsonFile(SCANS_FILE, []);
                        var idx = fresh.length - 1;
                        if (idx >= 0 && fresh[idx].at === shareRecord.at) { fresh[idx].location = loc; writeJsonFile(SCANS_FILE, fresh); }
                    }
                    sheets.logShare(shareRecord);
                }).catch(function () { sheets.logShare(shareRecord); });
            }
            // Notify the owner that a visitor shared the card.
            // Include who (device, OS, browser, IP, location) and when (timestamp).
            var uaInfo = sheets.parseUserAgent(shareRecord.ua);
            var deviceDesc = uaInfo.device + ' · ' + uaInfo.os + ' · ' + uaInfo.browser;
            ipLocation(shareRecord.ip).then(function (loc) {
                var where = loc || 'Unknown location';
                notifications.add('card_share', 'Card shared',
                    'Someone shared your digital business card from ' + where + ' on ' + deviceDesc + ' at ' + shareRecord.at + '.',
                    { method: shareRecord.method || '', location: where, device: deviceDesc, ip: shareRecord.ip, sharedAt: shareRecord.at });
            }).catch(function () {
                notifications.add('card_share', 'Card shared',
                    'Someone shared your digital business card on ' + deviceDesc + ' at ' + shareRecord.at + '.',
                    { method: shareRecord.method || '', device: deviceDesc, ip: shareRecord.ip, sharedAt: shareRecord.at });
            });
            sendJson(res, 200, { ok: true });
        });
        return;
    }
    // Record a booking request (visitor selected a date/time on the scheduling tool).
    if (req.method === 'POST' && url.pathname.startsWith('/api/card/book/')) {
        var cardId = decodeURIComponent(url.pathname.slice('/api/card/book/'.length));
        var card = readJsonFile(CARD_FILE, null);
        if (!card || card.id !== cardId) {
            sendJson(res, 404, { ok: false, message: 'Card not found.' });
            return;
        }
        readJsonBody(req, 4096).then(function (body) {
            var booking = {
                cardId: cardId,
                at: new Date().toISOString(),
                type: 'booking',
                date: String((body && body.date) || '').slice(0, 60),
                time: String((body && body.time) || '').slice(0, 40),
                name: String((body && body.name) || '').slice(0, 120),
                email: String((body && body.email) || '').slice(0, 200),
                ua: String(req.headers['user-agent'] || '').slice(0, 300),
                ref: String(req.headers.referer || '').slice(0, 300),
                ip: clientIp(req),
                location: ''
            };
            var scans = readJsonFile(SCANS_FILE, []);
            scans.push(booking);
            if (scans.length > 1000) scans.splice(0, scans.length - 1000);
            writeJsonFile(SCANS_FILE, scans);
            if (sheets.isConfigured()) {
                ipLocation(booking.ip).then(function (loc) {
                    booking.location = loc;
                    sheets.logBooking(booking);
                    email.sendBookingNotification(booking, card.name);
                }).catch(function () { sheets.logBooking(booking); email.sendBookingNotification(booking, card.name); });
            } else if (email.isConfigured()) {
                ipLocation(booking.ip).then(function (loc) {
                    booking.location = loc;
                    email.sendBookingNotification(booking, card.name);
                }).catch(function () { email.sendBookingNotification(booking, card.name); });
            }
            // Write the meeting onto the linked Google Calendar (non-blocking).
            calendar.createEvent(booking).catch(function () {});
            // Show the booking in the in-app bell too (the email alert was already sent above).
            notifications.add('card_booking', 'New meeting booking',
                (booking.name || 'Someone') + ' booked ' + (booking.date || '') + ' at ' + (booking.time || '') + '.',
                { name: booking.name || '', email: booking.email || '', date: booking.date || '', time: booking.time || '' },
                { email: false });
            sendJson(res, 200, { ok: true });
        });
        return;
    }
    // Record a contact request (visitor leaves their phone number on the card page).
    if (req.method === 'POST' && url.pathname.startsWith('/api/card/contact/')) {
        var cardId = decodeURIComponent(url.pathname.slice('/api/card/contact/'.length));
        var card = readJsonFile(CARD_FILE, null);
        if (!card || card.id !== cardId) {
            sendJson(res, 404, { ok: false, message: 'Card not found.' });
            return;
        }
        readJsonBody(req, 4096).then(function (body) {
            var phone = String((body && body.phone) || '').slice(0, 40);
            var name = String((body && body.name) || '').slice(0, 120);
            var address = String((body && body.address) || '').slice(0, 300);
            var contactRecord = {
                cardId: cardId,
                at: new Date().toISOString(),
                type: 'contact',
                phone: phone,
                name: name,
                address: address,
                ua: String(req.headers['user-agent'] || '').slice(0, 300),
                ref: String(req.headers.referer || '').slice(0, 300),
                ip: clientIp(req),
                location: ''
            };
            var scans = readJsonFile(SCANS_FILE, []);
            scans.push(contactRecord);
            if (scans.length > 1000) scans.splice(0, scans.length - 1000);
            writeJsonFile(SCANS_FILE, scans);
            // Fire-and-forget: look up location, then log to Google Sheets.
            if (sheets.isConfigured()) {
                ipLocation(contactRecord.ip).then(function (loc) {
                    contactRecord.location = loc;
                    sheets.logContact(contactRecord);
                }).catch(function () { sheets.logContact(contactRecord); });
            }
            // Notify the owner of the callback request.
            var cbMsg = (contactRecord.name || 'Someone') + ' requested a callback' + (contactRecord.phone ? ' at ' + contactRecord.phone : '') + '.';
            if (address) { cbMsg += ' Address: ' + address + '.'; }
            notifications.add('card_callback', 'Callback requested', cbMsg,
                { name: contactRecord.name || '', phone: contactRecord.phone || '', address: address });
            sendJson(res, 200, { ok: true });
        });
        return;
    }
    // Export all scan and share records as a CSV download (same data logged to Google Sheets).
    if (req.method === 'GET' && url.pathname === '/api/card/scans/export') {
        var card = readJsonFile(CARD_FILE, null);
        var allScans = readJsonFile(SCANS_FILE, []);
        var myScans = card ? allScans.filter(function (s) { return s.cardId === card.id; }) : [];
        // Sort newest first so the CSV reads the same way the dashboard does.
        myScans.sort(function (a, b) { return (b.at || '') < (a.at || '') ? -1 : (b.at || '') > (a.at || '') ? 1 : 0; });
        var info = sheets.parseUserAgent;
        var rows = [['Timestamp', 'Event', 'Name', 'Phone', 'Location', 'Device', 'OS', 'Browser', 'Method', 'User Agent', 'Referrer']];
        myScans.forEach(function (s) {
            var ua = info(s.ua);
            rows.push([
                s.at || '',
                s.type === 'share' ? 'Share' : s.type === 'contact' ? 'Contact' : 'Scan',
                s.name || '',
                s.phone || '',
                s.location || '',
                ua.device,
                ua.os,
                ua.browser,
                s.method || '',
                s.ua || '',
                s.ref || ''
            ]);
        });
        var csv = rows.map(function (r) {
            return r.map(function (cell) {
                var v = String(cell);
                if (/[",\n]/.test(v)) v = '"' + v.replace(/"/g, '""') + '"';
                return v;
            }).join(',');
        }).join('\n');
        res.writeHead(200, {
            'Content-Type': 'text/csv',
            'Content-Disposition': 'attachment; filename="card-activity.csv"'
        });
        res.end(csv);
        return;
    }
    // Google Sheets connection status and direct link (for the analytics page).
    if (req.method === 'GET' && url.pathname === '/api/sheets/status') {
        sendJson(res, 200, { connected: sheets.isConfigured(), url: sheets.getSheetUrl() });
        return;
    }
    // Google Calendar connection status (Settings card) — probes the calendar so
    // a configured but unshared calendar reports Google's own reason.
    if (req.method === 'GET' && url.pathname === '/api/calendar/status') {
        calendar.status().then(function (state) {
            sendJson(res, 200, state);
        }).catch(function (err) {
            sendJson(res, 200, { connected: false, configured: false, reason: String((err && err.message) || err) });
        });
        return;
    }
    // Upcoming events from the linked calendar (week view).
    if (req.method === 'GET' && url.pathname === '/api/calendar/events') {
        calendar.listUpcomingEvents(url.searchParams.get('days')).then(function (events) {
            sendJson(res, 200, { connected: calendar.isConfigured(), events: events });
        }).catch(function (err) {
            sendJson(res, 200, { connected: calendar.isConfigured(), events: [], reason: String((err && err.message) || err) });
        });
        return;
    }
    // Scan analytics for the owner: total count and recent scan details.
    if (req.method === 'GET' && url.pathname === '/api/card/scans') {
        var card = readJsonFile(CARD_FILE, null);
        if (!card) {
            sendJson(res, 200, { ok: true, total: 0, scans: [], scanCount: 0, shares: 0, bookings: 0, callbacks: 0 });
            return;
        }
        var allScans = readJsonFile(SCANS_FILE, []);
        var myScans = allScans.filter(function (s) { return s.cardId === card.id; });
        var shareCount = myScans.filter(function (s) { return s.type === 'share'; }).length;
        var scanCount = myScans.filter(function (s) { return !s.type || (s.type !== 'share' && s.type !== 'booking' && s.type !== 'contact'); }).length;
        var bookingCount = myScans.filter(function (s) { return s.type === 'booking'; }).length;
        var callbackCount = myScans.filter(function (s) { return s.type === 'contact'; }).length;
        sendJson(res, 200, {
            ok: true,
            total: myScans.length,
            shares: shareCount,
            scans: myScans.slice(-50).reverse(),
            scanCount: scanCount,
            bookings: bookingCount,
            callbacks: callbackCount
        });
        return;
    }

    // ---- Activity notifications (the in-app bell) ----
    // List notifications newest-first with the unread count for the badge.
    if (req.method === 'GET' && url.pathname === '/api/notifications') {
        sendJson(res, 200, notifications.list());
        return;
    }
    // Create a notification from the app (a new lead or a status/stage change that
    // only the client sees). Also fires the email alert.
    if (req.method === 'POST' && url.pathname === '/api/notifications') {
        readJsonBody(req, 16 * 1024).then(function (body) {
            if (!body) { sendJson(res, 400, { ok: false, message: 'Invalid notification.' }); return; }
            var notif = notifications.add(
                String(body.type || 'activity').slice(0, 40),
                String(body.title || 'Notification').slice(0, 200),
                String(body.message || '').slice(0, 1000),
                body.meta && typeof body.meta === 'object' ? body.meta : {},
                { email: body.email === false ? false : true }
            );
            sendJson(res, 200, { ok: true, notification: notif });
        });
        return;
    }
    // Mark every notification as read (the bell calls this when opened).
    if (req.method === 'POST' && url.pathname === '/api/notifications/read-all') {
        notifications.markAllRead();
        sendJson(res, 200, { ok: true, unread: 0 });
        return;
    }

    // ---- Mass texting (Referrals page) ----
    // Whether the app can send texts itself, or the page should hand the message
    // to the phone's own Messages app.
    if (req.method === 'GET' && url.pathname === '/api/sms/status') {
        sendJson(res, 200, { configured: sms.isConfigured() });
        return;
    }
    // One text to every selected customer and referral. Answers per recipient so
    // the page can report who went through and who did not.
    if (req.method === 'POST' && url.pathname === '/api/sms/send') {
        readJsonBody(req, 128 * 1024).then(function (body) {
            if (!sms.isConfigured()) {
                sendJson(res, 200, {
                    ok: false,
                    configured: false,
                    code: 'not_configured',
                    message: 'Texting isn\'t connected yet - add your Twilio credentials to send from the app.'
                });
                return;
            }
            var message = String((body && body.message) || '').trim();
            var recipients = body && Array.isArray(body.recipients) ? body.recipients : [];
            if (!message) {
                sendJson(res, 400, { ok: false, configured: true, message: 'A message is required.' });
                return;
            }
            if (!recipients.length) {
                sendJson(res, 400, { ok: false, configured: true, message: 'Pick at least one customer to text.' });
                return;
            }
            sms.sendMass(message, recipients)
                .then(function (payload) {
                    // Record the blast in the activity bell (no second email for it).
                    notifications.add('sms_blast', 'Mass text sent',
                        payload.sent + ' of ' + payload.total + ' texts sent to customers.',
                        { sent: payload.sent, failed: payload.failed },
                        { email: false });
                    sendJson(res, 200, payload);
                })
                .catch(function (error) {
                    sendJson(res, 500, {
                        ok: false,
                        configured: true,
                        message: String((error && error.message) || error)
                    });
                });
        });
        return;
    }

    sendJson(res, 404, { error: 'not found' });
}

// Says which Regrid token this process picked up, so a replaced token is verifiable
// from the logs (fingerprint + expiry + sandbox flag, never the token itself).
regridLog('info', 'token loaded', REGRID_TOKEN_INFO);

module.exports = { handler, analyzeBill };
if (require.main === module) {
    http.createServer(handler).listen(PORT, '0.0.0.0', () => console.log('uploads api listening on ' + PORT));
}
