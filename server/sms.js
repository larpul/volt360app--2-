'use strict';

// Mass texting for Solar360, sent through Twilio's REST API.
// Uses only Node.js built-in fetch — no npm install needed.
//
// Setup (the user does this once):
//   1. Create a Twilio account at twilio.com and buy an SMS-capable number.
//      US numbers also need A2P 10DLC brand + campaign registration before
//      messages to US mobiles are delivered.
//   2. Set env vars: TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN and either
//      TWILIO_FROM_NUMBER (the sending number) or TWILIO_MESSAGING_SERVICE_SID.
//
// Without the credentials the rest of the app keeps working: the referrals page
// reports that texting is not connected yet and can still hand the message to
// the phone's own Messages app.

const ACCOUNT_SID = process.env.TWILIO_ACCOUNT_SID || '';
const AUTH_TOKEN = process.env.TWILIO_AUTH_TOKEN || '';
const FROM_NUMBER = process.env.TWILIO_FROM_NUMBER || '';
const MESSAGING_SERVICE = process.env.TWILIO_MESSAGING_SERVICE_SID || '';

// A bulk send is one HTTP request from the app, so keep the fan-out bounded.
const MAX_RECIPIENTS = 200;
const MAX_MESSAGE = 1000;
const CONCURRENCY = 5;

function isConfigured() {
    return !!(ACCOUNT_SID && AUTH_TOKEN && (FROM_NUMBER || MESSAGING_SERVICE));
}

// "(512) 555-0143" and "15125550143" both become "+15125550143"; anything that
// is not a plausible phone number becomes '' so it is reported, never dialled.
function normalizePhone(raw) {
    const value = String(raw || '').trim();
    if (!value || /[a-z@]/i.test(value)) {
        return '';
    }
    if (value.charAt(0) === '+') {
        const rest = value.slice(1).replace(/\D/g, '');
        return rest.length >= 8 && rest.length <= 15 ? '+' + rest : '';
    }
    const digits = value.replace(/\D/g, '');
    if (digits.length === 10) {
        return '+1' + digits;
    }
    if (digits.length === 11 && digits.charAt(0) === '1') {
        return '+' + digits;
    }
    return digits.length >= 8 && digits.length <= 15 ? '+' + digits : '';
}

// One message. Resolves to { ok, sid } or { ok: false, error }.
async function sendOne(to, body) {
    const params = new URLSearchParams();
    params.set('To', to);
    params.set('Body', body);
    if (MESSAGING_SERVICE) {
        params.set('MessagingServiceSid', MESSAGING_SERVICE);
    }
    else {
        params.set('From', FROM_NUMBER);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
        const response = await fetch(
            'https://api.twilio.com/2010-04-01/Accounts/' + encodeURIComponent(ACCOUNT_SID) + '/Messages.json',
            {
                method: 'POST',
                signal: controller.signal,
                headers: {
                    Authorization: 'Basic ' + Buffer.from(ACCOUNT_SID + ':' + AUTH_TOKEN).toString('base64'),
                    'Content-Type': 'application/x-www-form-urlencoded'
                },
                body: params.toString()
            }
        );
        const text = await response.text();
        let parsed = null;
        try { parsed = JSON.parse(text); } catch (error) { parsed = null; }
        if (response.ok) {
            return { ok: true, sid: (parsed && parsed.sid) || '' };
        }
        return { ok: false, error: (parsed && parsed.message) || ('Twilio answered ' + response.status) };
    }
    catch (error) {
        return { ok: false, error: String((error && error.message) || error) };
    }
    finally {
        clearTimeout(timer);
    }
}

// Send the same text to every recipient, a few at a time, and report each one.
// The same number is only texted once even when a customer and a referral share it.
async function sendMass(message, recipients) {
    const body = String(message || '').trim().slice(0, MAX_MESSAGE);
    const queue = [];
    const seen = {};
    (Array.isArray(recipients) ? recipients : []).forEach(function (recipient) {
        if (queue.length >= MAX_RECIPIENTS) {
            return;
        }
        const name = String((recipient && recipient.name) || '').slice(0, 80);
        const phone = normalizePhone(recipient && recipient.phone);
        if (!phone) {
            queue.push({ name: name, phone: String((recipient && recipient.phone) || ''), ok: false, error: 'Not a phone number' });
            return;
        }
        if (seen[phone]) {
            return;
        }
        seen[phone] = true;
        queue.push({ name: name, phone: phone });
    });

    const results = [];
    for (let i = 0; i < queue.length; i += CONCURRENCY) {
        const batch = queue.slice(i, i + CONCURRENCY);
        const answers = await Promise.all(batch.map(function (row) {
            if (row.error) {
                return Promise.resolve(row);
            }
            return sendOne(row.phone, body).then(function (answer) {
                return {
                    name: row.name,
                    phone: row.phone,
                    ok: answer.ok,
                    error: answer.ok ? '' : answer.error,
                    sid: answer.sid || ''
                };
            });
        }));
        answers.forEach(function (answer) { results.push(answer); });
    }

    const sent = results.filter(function (row) { return row.ok; }).length;
    return {
        ok: sent > 0,
        configured: true,
        sent: sent,
        failed: results.length - sent,
        total: results.length,
        results: results
    };
}

module.exports = { isConfigured, normalizePhone, sendMass, MAX_RECIPIENTS };
