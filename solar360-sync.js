// Sends this device's records to the server so the Voltage app can read them through
// /api/export. Nothing is sent while nothing has changed. The assistant chat is not included.
(function () {
    'use strict';

    var DEVICE_KEY = 'solar360_device_id';
    var CHECK_MS = 10000;
    // The fields a rep can change. The map adds others of its own, which are not edits.
    var EDITABLE = ['customerName', 'ownerName', 'phone', 'email', 'locationAddress', 'status', 'systemSize',
        'technicianNotes', 'decisionReason', 'pipelineStage', 'concerns', 'appointmentDate', 'appointmentTime',
        'visitDate', 'visitMinutes'];
    // Prospects added on the map are numbered from the same start after every reload.
    var session = Date.now().toString(36);
    var baseline = null;
    var lastSent = '';
    var sending = false;

    function read(key, fallback) {
        try { return JSON.parse(localStorage.getItem(key)) || fallback; }
        catch (e) { return fallback; }
    }

    function deviceId() {
        var id = localStorage.getItem(DEVICE_KEY);
        if (!id) {
            id = 'device_' + Array.from(crypto.getRandomValues(new Uint8Array(12)), function (b) {
                return b.toString(16).padStart(2, '0');
            }).join('');
            localStorage.setItem(DEVICE_KEY, id);
        }
        return id;
    }

    function fingerprint(note) {
        return JSON.stringify(EDITABLE.map(function (field) {
            var value = note[field];
            return value === undefined || value === null || (Array.isArray(value) && !value.length) ? '' : value;
        }));
    }

    function prospects() {
        var data = window.solar360Snapshot();
        if (!baseline) {
            baseline = {};
            data.inquiries.forEach(function (item) { baseline[item.id] = fingerprint(data.notes[item.id] || {}); });
        }
        return data.inquiries.map(function (item) {
            var note = data.notes[item.id] || {};
            var added = !(item.id in baseline);
            return Object.assign({}, note, {
                id: added ? item.id + '-' + session : item.id,
                lat: item.lat,
                lng: item.lng,
                files: (note.files || []).map(function (file) { return { name: file.name || '' }; }),
                edited: added || fingerprint(note) !== baseline[item.id]
            });
        });
    }

    function leads() {
        var ledger = read('solar360_leads', {});
        return Object.keys(ledger).map(function (id) {
            var added = baseline && !(id in baseline);
            return Object.assign({}, ledger[id], { id: id, prospectId: added ? id + '-' + session : id });
        });
    }

    function sync() {
        if (sending || !window.solar360Snapshot) { return; }
        var body;
        try {
            body = JSON.stringify({
                deviceId: deviceId(),
                rep: localStorage.getItem('solar360_rep_name') || '',
                prospects: prospects(),
                leads: leads(),
                visits: read('solar360_visit_log', []),
                knocks: read('solar360_knocks', {}).entries || [],
                customers: read('solar360_customer_referrals', []),
                appointments: read('solar360_schedule', [])
            });
        } catch (e) { return; }
        if (body === lastSent) { return; }
        sending = true;
        fetch('/api/sync', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body })
            .then(function (response) { if (response.ok) { lastSent = body; } })
            .catch(function () { /* offline: the next check tries again */ })
            .then(function () { sending = false; });
    }

    setTimeout(sync, 3000);
    setInterval(sync, CHECK_MS);
    document.addEventListener('visibilitychange', function () { if (document.hidden) { sync(); } });
})();
