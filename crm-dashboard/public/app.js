import { h } from './dom.js';
import { activityPage } from './activity.js';
import { detailPanel, listPage } from './lists.js';
import { overview } from './overview.js';
import { formatMoment } from './ui.js';

const PAGES = [['overview', 'Overview'], ['prospects', 'Prospects'], ['leads', 'Leads'], ['appointments', 'Appointments'], ['customers', 'Customers'], ['activity', 'Activity']];
const root = document.getElementById('root');
let session = null;
let data = null;
let problem = '';
let loading = false;
let listKind = '';

async function api(path, options) {
    try {
        const response = await fetch(path, options);
        return { status: response.status, body: await response.json() };
    } catch {
        return { status: 0, body: { ok: false, message: 'The dashboard could not be reached. Check your connection.' } };
    }
}

const brand = () => h('div', { className: 'brand' }, h('img', { src: '/icon.svg', alt: '', width: 32, height: 32 }), h('span', null, 'Volt360 ', h('em', null, 'CRM')));
const demoBanner = () => session.demo && h('div', { className: 'demo', role: 'note' }, h('strong', null, 'Demo data.'), ' Every name and number here is invented.');

function signInPage(message = '') {
    const password = h('input', { type: 'password', id: 'password', autocomplete: 'current-password', required: true, autofocus: true });
    const button = h('button', { className: 'button primary' }, 'Sign in');
    const error = h('p', { className: 'error', role: 'alert' }, message);
    const submit = async event => {
        event.preventDefault();
        button.disabled = true;
        error.textContent = '';
        const { status, body } = await api('/api/login', {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: password.value })
        });
        if (status === 200) { session.signedIn = true; draw(); load(); return; }
        button.disabled = false;
        error.textContent = body.message;
        password.select();
    };
    root.replaceChildren(h('main', { className: 'gate' }, h('div', { className: 'gate_card' }, brand(), session.ready
        ? h('form', { onsubmit: submit }, h('h1', null, 'Sign in'), h('label', { for: 'password' }, 'Dashboard password'), password, error, button)
        : h('div', null, h('h1', null, 'Not set up yet'), h('p', null, 'This dashboard is locked until its DASHBOARD_PASSWORD is set to at least 12 characters.')),
    demoBanner())));
}

async function load() {
    loading = true;
    problem = '';
    draw();
    const { status, body } = await api('/api/data');
    loading = false;
    if (status === 401) { session.signedIn = false; data = null; signInPage('Your session ended. Sign in again.'); return; }
    if (body.ok) { data = body; } else { problem = body.message; }
    listKind = '';
    draw();
}

async function signOut() {
    const { status } = await api('/api/logout', { method: 'POST' });
    if (status !== 200) { problem = 'Could not sign out. Try again.'; draw(); return; }
    data = null;
    session.signedIn = false;
    signInPage();
}

const route = () => {
    const [page, uid] = location.hash.replace(/^#\/?/, '').split('/');
    return { page: PAGES.some(([name]) => name === page) ? page : 'overview', uid };
};

const skeleton = () => h('div', { className: 'skeleton', role: 'status', 'aria-label': 'Loading records' }, Array.from({ length: 6 }, () => h('i')));
const errorCard = () => h('div', { className: 'notice bad', role: 'alert' }, h('strong', null, data ? 'Could not refresh' : 'Could not load your records'),
    h('p', null, problem, data && ' The records below are from the last refresh.'), h('button', { type: 'button', className: 'button', onclick: load }, 'Try again'));

function shell(page) {
    return h('div', { className: 'shell' },
        h('aside', null, brand(),
            h('nav', { 'aria-label': 'Pages' }, PAGES.map(([name, label]) => h('a', { href: '#/' + name, 'aria-current': name === page ? 'page' : null }, label))),
            h('button', { type: 'button', className: 'sign_out', onclick: signOut }, 'Sign out')),
        h('main', null, demoBanner(),
            h('div', { className: 'refresh' }, h('span', { className: 'note' }, data ? 'Updated ' + formatMoment(data.exportedAt) : ''),
                h('button', { type: 'button', className: 'button', disabled: loading, onclick: load }, loading ? 'Loading…' : 'Refresh')),
            h('div', { id: 'page' })));
}

function draw() {
    if (!session.signedIn) { signInPage(); return; }
    const { page, uid } = route();
    document.querySelector('dialog')?.remove();
    // Opening or closing a record keeps the list, its search and its scroll position.
    if (page !== listKind) {
        const strip = document.querySelector('nav')?.scrollLeft || 0;
        root.replaceChildren(shell(page));
        document.querySelector('nav').scrollLeft = strip;
        document.querySelector('[aria-current]').scrollIntoView({ block: 'nearest', inline: 'nearest' });
        const view = document.getElementById('page');
        if (problem) { view.append(errorCard()); }
        if (data) { view.append(page === 'overview' ? overview(data, draw) : page === 'activity' ? activityPage(data, draw) : listPage(page, data[page])); }
        else if (loading) { view.append(skeleton()); }
        listKind = data && !loading && Array.isArray(data[page]) ? page : '';
    }
    if (uid && data && Array.isArray(data[page])) {
        const panel = detailPanel(page, data[page].find(item => item.uid === uid));
        document.body.append(panel);
        panel.showModal();
    }
}

let lastPage = '';
window.addEventListener('hashchange', () => {
    if (!session) { return; }
    draw();
    if (route().page !== lastPage) { window.scrollTo(0, 0); lastPage = route().page; }
});

async function start() {
    const { body } = await api('/api/session');
    if (!body.ok) { root.replaceChildren(h('main', { className: 'gate' }, h('p', { className: 'error', role: 'alert' }, body.message))); return; }
    session = body;
    lastPage = route().page;
    if (session.signedIn) { load(); } else { signInPage(); }
}
start();
