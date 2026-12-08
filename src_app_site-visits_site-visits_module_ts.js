"use strict";
(self["webpackChunkapp"] = self["webpackChunkapp"] || []).push([["src_app_site-visits_site-visits_module_ts"],{

/***/ 9230:
/*!****************************************************************!*\
  !*** ./src/app/site-visits/site-visits-routing.module.ts ***!
  \****************************************************************/
/***/ ((__unused_webpack_module, __webpack_exports__, __webpack_require__) => {

"use strict";
__webpack_require__.r(__webpack_exports__);
/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   "SiteVisitsPageRoutingModule": () => (/* binding */ SiteVisitsPageRoutingModule)
/* harmony export */ });
/* harmony import */ var tslib__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! tslib */ 4929);
/* harmony import */ var _angular_core__WEBPACK_IMPORTED_MODULE_2__ = __webpack_require__(/*! @angular/core */ 3184);
/* harmony import */ var _angular_router__WEBPACK_IMPORTED_MODULE_3__ = __webpack_require__(/*! @angular/router */ 2816);
/* harmony import */ var _site_visits_page__WEBPACK_IMPORTED_MODULE_0__ = __webpack_require__(/*! ./site-visits.page */ 9232);




const routes = [
    {
        path: '',
        component: _site_visits_page__WEBPACK_IMPORTED_MODULE_0__.SiteVisitsPage
    }
];
let SiteVisitsPageRoutingModule = class SiteVisitsPageRoutingModule {
};
SiteVisitsPageRoutingModule = (0,tslib__WEBPACK_IMPORTED_MODULE_1__.__decorate)([
    (0,_angular_core__WEBPACK_IMPORTED_MODULE_2__.NgModule)({
        imports: [_angular_router__WEBPACK_IMPORTED_MODULE_3__.RouterModule.forChild(routes)],
        exports: [_angular_router__WEBPACK_IMPORTED_MODULE_3__.RouterModule],
    })
], SiteVisitsPageRoutingModule);



/***/ }),

/***/ 9231:
/*!*******************************************************!*\
  !*** ./src/app/site-visits/site-visits.module.ts ***!
  \*******************************************************/
/***/ ((__unused_webpack_module, __webpack_exports__, __webpack_require__) => {

"use strict";
__webpack_require__.r(__webpack_exports__);
/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   "SiteVisitsPageModule": () => (/* binding */ SiteVisitsPageModule)
/* harmony export */ });
/* harmony import */ var tslib__WEBPACK_IMPORTED_MODULE_2__ = __webpack_require__(/*! tslib */ 4929);
/* harmony import */ var _angular_core__WEBPACK_IMPORTED_MODULE_3__ = __webpack_require__(/*! @angular/core */ 3184);
/* harmony import */ var _angular_common__WEBPACK_IMPORTED_MODULE_4__ = __webpack_require__(/*! @angular/common */ 6362);
/* harmony import */ var _ionic_angular__WEBPACK_IMPORTED_MODULE_5__ = __webpack_require__(/*! @ionic/angular */ 3819);
/* harmony import */ var _site_visits_routing_module__WEBPACK_IMPORTED_MODULE_0__ = __webpack_require__(/*! ./site-visits-routing.module */ 9230);
/* harmony import */ var _site_visits_page__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! ./site-visits.page */ 9232);







let SiteVisitsPageModule = class SiteVisitsPageModule {
};
SiteVisitsPageModule = (0,tslib__WEBPACK_IMPORTED_MODULE_2__.__decorate)([
    (0,_angular_core__WEBPACK_IMPORTED_MODULE_3__.NgModule)({
        imports: [
            _angular_common__WEBPACK_IMPORTED_MODULE_4__.CommonModule,
            _ionic_angular__WEBPACK_IMPORTED_MODULE_5__.IonicModule,
            _site_visits_routing_module__WEBPACK_IMPORTED_MODULE_0__.SiteVisitsPageRoutingModule
        ],
        declarations: [_site_visits_page__WEBPACK_IMPORTED_MODULE_1__.SiteVisitsPage]
    })
], SiteVisitsPageModule);



/***/ }),

/***/ 9232:
/*!***************************************************!*\
  !*** ./src/app/site-visits/site-visits.page.ts ***!
  \***************************************************/
/***/ ((__unused_webpack_module, __webpack_exports__, __webpack_require__) => {

"use strict";
__webpack_require__.r(__webpack_exports__);
/* harmony export */ __webpack_require__.d(__webpack_exports__, {
/* harmony export */   "SiteVisitsPage": () => (/* binding */ SiteVisitsPage)
/* harmony export */ });
/* harmony import */ var tslib__WEBPACK_IMPORTED_MODULE_2__ = __webpack_require__(/*! tslib */ 4929);
/* harmony import */ var _angular_core__WEBPACK_IMPORTED_MODULE_1__ = __webpack_require__(/*! @angular/core */ 3184);
/* harmony import */ var src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__ = __webpack_require__(/*! src/app/inquiry-store */ 9200);

// The appointment log: every prospect's scheduled appointment in one place. Each prospect
// note in the inquiry store carries an appointmentDate/appointmentTime (seeded from the demo
// houses, or set from the map), and this page reads them back as a chronological list with a
// per-appointment status - Scheduled (today or later), Completed (past and a site visit was
// recorded for the property) or Missed (past with no visit). Each row also has a status
// dropdown (the 14 prospect statuses); picking Follow up or Reschedule opens an Ionic
// date+time picker so the rep can set a new appointment time, which updates the row in place.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const template = `<ion-header>
    <ion-toolbar>
        <ion-buttons slot="start">
            <ion-menu-button></ion-menu-button>
        </ion-buttons>
        <ion-title>Appointments</ion-title>
    </ion-toolbar>
</ion-header>

<ion-content class="bg_color" fullscreen>
    <div class="visits_wrap">
        <div class="visits_hero">
            <h2>{{ appointmentCount }}</h2>
            <span>appointments scheduled</span>
            <p>{{ nextLabel }}</p>
            <div class="hero_status_row d-flex">
                <span class="hero_status st_scheduled">Scheduled {{ statusCounts.Scheduled }}</span>
                <span class="hero_status st_completed">Completed {{ statusCounts.Completed }}</span>
                <span class="hero_status st_missed">Missed {{ statusCounts.Missed }}</span>
            </div>
        </div>

        <div class="visits_card">
            <div class="card_head d-flex">
                <h3>Appointment log</h3>
            </div>
            <p class="empty_note" *ngIf="!appointments.length">No appointments scheduled yet. Set an appointment date on a prospect from the map and it lands here.</p>
            <div class="visit_row d-flex" *ngFor="let appt of appointments">
                <div class="date_box">
                    <strong>{{ appt.day }}</strong>
                    <span>{{ appt.month }}</span>
                </div>
                <div class="visit_body">
                    <div class="appt_top d-flex">
                        <h4>{{ appt.customerName }}</h4>
                        <span class="appt_status {{ appt.statusClass }}">{{ appt.status }}</span>
                    </div>
                    <p class="visit_addr">{{ appt.locationAddress }}</p>
                    <div class="visit_meta d-flex">
                        <span class="meta_item"><strong>Time</strong>{{ appt.time }}</span>
                        <span class="meta_item"><strong>Stage</strong>{{ appt.stage }}</span>
                    </div>
                    <div class="status_select">
                        <button type="button" class="status_select_btn" (click)="toggleStatusMenu(appt.id)">
                            <span class="status_dot" [style.background]="appt.swatch"></span>
                            <span class="status_select_label">{{ appt.prospectStatus }}</span>
                            <ion-icon class="zmdi zmdi-caret-down" [class.open]="openStatusId === appt.id"></ion-icon>
                        </button>
                        <div class="status_menu" *ngIf="openStatusId === appt.id">
                            <button type="button" class="status_menu_item" *ngFor="let tile of statusTiles" (click)="pickStatus(appt, tile)">
                                <span class="status_dot" [style.background]="tile.swatch"></span>{{ tile.name }}
                            </button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    </div>

    <div class="status_backdrop" *ngIf="openStatusId" (click)="openStatusId = null"></div>

    <div class="picker_overlay" *ngIf="rescheduleId">
        <div class="picker_sheet">
            <div class="picker_head d-flex">
                <h3>{{ rescheduleMode === 'Reschedule' ? 'Reschedule appointment' : 'Set follow-up appointment' }}</h3>
                <ion-icon class="zmdi zmdi-close" (click)="closeReschedule()"></ion-icon>
            </div>
            <p class="picker_sub">{{ rescheduleName }} &middot; pick a new date and time</p>
            <ion-datetime class="appt_picker" presentation="date-time" [value]="pickerValue" (ionChange)="onPickerChange($event)"></ion-datetime>
            <div class="picker_actions d-flex">
                <ion-button fill="clear" (click)="closeReschedule()">Cancel</ion-button>
                <ion-button class="picker_save" (click)="saveReschedule()">Save appointment</ion-button>
            </div>
        </div>
    </div>
</ion-content>`;

const styles = `ion-header {
  background: var(--white_gradient);
}
ion-header ion-toolbar ion-title {
  color: var(--text-dark);
  font-weight: 600;
}
.visits_wrap {
  padding-bottom: 30px;
}
.visits_hero {
  width: calc(100% - 40px);
  margin: 0 auto 15px auto;
  padding: 20px;
  border-radius: 16px;
  background: linear-gradient(135deg, var(--primary) 0%, #FF7110 100%);
  box-shadow: 0 15px 12px -8px rgba(0, 0, 0, 0.25);
}
.visits_hero h2 {
  margin: 0;
  color: #ffffff;
  font-size: 2.3rem !important;
  font-weight: 700;
  line-height: 1;
}
.visits_hero span {
  display: block;
  margin-top: 5px;
  color: rgba(255, 255, 255, 0.85);
  font-size: 0.72rem !important;
  font-weight: 600;
  letter-spacing: 0.08em;
  text-transform: none;
}
.visits_hero p {
  margin: 10px 0 0 0;
  color: #ffffff;
  font-size: 0.85rem !important;
  font-weight: 500;
}
.hero_status_row {
  flex-wrap: wrap;
  margin-top: 12px;
  gap: 8px;
}
.hero_status {
  padding: 5px 11px;
  border-radius: 20px;
  background: rgba(255, 255, 255, 0.18);
  color: #ffffff;
  font-size: 0.66rem !important;
  font-weight: 700;
  letter-spacing: 0.03em;
}
.visits_card {
  width: calc(100% - 40px);
  margin: 0 auto 15px auto;
  padding: 16px;
  background: var(--bg-white);
  border-radius: 14px;
  box-shadow: 0 15px 12px -8px rgba(0, 0, 0, 0.1);
}
.card_head h3 {
  margin: 0;
  color: var(--text-dark);
  font-size: 1rem !important;
  font-weight: 600;
}
.empty_note {
  margin: 12px 0 0 0;
  color: var(--text-light2);
  font-size: 0.8rem !important;
  line-height: 1.5;
}
.visit_row {
  padding: 14px 0;
  border-bottom: 1px solid var(--border-line-color);
  position: relative;
}
.visit_row:last-child {
  padding-bottom: 0;
  border-bottom: 0;
}
.date_box {
  min-width: 44px;
  width: 44px;
  height: 46px;
  margin-right: 12px;
  border-radius: 12px;
  background: rgba(255, 113, 16, 0.1);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.date_box strong {
  color: var(--primary);
  font-size: 1.05rem !important;
  font-weight: 700;
  line-height: 1;
}
.date_box span {
  margin-top: 3px;
  color: var(--text-light2);
  font-size: 0.62rem !important;
  font-weight: 600;
  text-transform: none;
}
.visit_body {
  width: 100%;
  overflow: visible;
}
.appt_top {
  align-items: center;
  justify-content: space-between;
}
.visit_body h4 {
  margin: 0 0 2px 0;
  color: var(--text-dark);
  font-size: 0.92rem !important;
  font-weight: 600;
}
.appt_status {
  flex-shrink: 0;
  padding: 3px 10px;
  border-radius: 20px;
  font-size: 0.62rem !important;
  font-weight: 700;
  letter-spacing: 0.02em;
  text-transform: uppercase;
}
.appt_status.scheduled {
  background: rgba(255, 113, 16, 0.12);
  color: var(--primary);
}
.appt_status.completed {
  background: rgba(22, 163, 74, 0.12);
  color: #16a34a;
}
.appt_status.missed {
  background: rgba(220, 38, 38, 0.12);
  color: #dc2626;
}
.visit_addr {
  margin: 0;
  color: var(--text-light2);
  font-size: 0.75rem !important;
}
.visit_meta {
  flex-wrap: wrap;
  margin-top: 8px;
}
.meta_item {
  margin: 0 8px 4px 0;
  padding: 4px 9px;
  border: 1px solid var(--border-line-color);
  border-radius: 20px;
  background: rgba(255, 113, 16, 0.08);
  color: var(--text-light2);
  font-size: 0.68rem !important;
  font-weight: 600;
}
.meta_item strong {
  margin-right: 5px;
  color: var(--text-dark);
  font-weight: 700;
}
.status_select {
  position: relative;
  margin-top: 10px;
}
.status_select_btn {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 6px 12px;
  border: 1px solid var(--border-line-color);
  border-radius: 20px;
  background: var(--bg-white);
  color: var(--text-dark);
  font-size: 0.7rem !important;
  font-weight: 600;
  cursor: pointer;
}
.status_select_btn .zmdi-caret-down {
  font-size: 0.8rem;
  color: var(--text-light2);
  transition: transform 0.18s;
}
.status_select_btn .zmdi-caret-down.open {
  transform: rotate(180deg);
}
.status_dot {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  flex-shrink: 0;
}
.status_menu {
  position: absolute;
  top: calc(100% + 6px);
  left: 0;
  z-index: 50;
  min-width: 200px;
  max-height: 220px;
  overflow-y: auto;
  padding: 6px;
  border-radius: 12px;
  background: var(--bg-white);
  box-shadow: 0 12px 24px -8px rgba(0, 0, 0, 0.25);
  border: 1px solid var(--border-line-color);
}
.status_menu_item {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 10px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--text-dark);
  font-size: 0.74rem !important;
  font-weight: 600;
  text-align: left;
  cursor: pointer;
}
.status_menu_item:active {
  background: rgba(255, 113, 16, 0.08);
}
.status_backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background: transparent;
}
.picker_overlay {
  position: fixed;
  inset: 0;
  z-index: 100000;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
}
.picker_sheet {
  width: 100%;
  max-width: 420px;
  max-height: 86vh;
  overflow-y: auto;
  border-radius: 18px;
  background: var(--bg-white);
  box-shadow: 0 20px 40px -12px rgba(0, 0, 0, 0.4);
  padding: 16px;
}
.picker_head {
  align-items: center;
  justify-content: space-between;
}
.picker_head h3 {
  margin: 0;
  color: var(--text-dark);
  font-size: 1rem !important;
  font-weight: 700;
}
.picker_head .zmdi-close {
  font-size: 1.3rem;
  color: var(--text-light2);
  cursor: pointer;
}
.picker_sub {
  margin: 6px 0 12px 0;
  color: var(--text-light2);
  font-size: 0.78rem !important;
  font-weight: 500;
}
.appt_picker {
  width: 100%;
  border-radius: 12px;
  --background: var(--bg-white);
}
.picker_actions {
  justify-content: flex-end;
  align-items: center;
  gap: 8px;
  margin-top: 12px;
}
.picker_save {
  --background: var(--primary);
  --background-activated: #e6640d;
  --color: #ffffff;
  font-weight: 600;
}`;

let SiteVisitsPage = class SiteVisitsPage {
    constructor() {
        this.appointments = [];
        this.appointmentCount = 0;
        this.nextLabel = 'No appointments yet';
        this.statusCounts = { Scheduled: 0, Completed: 0, Missed: 0 };
        this.statusTiles = src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__.STATUS_TILES;
        this.openStatusId = null;
        this.rescheduleId = null;
        this.rescheduleMode = '';
        this.rescheduleName = '';
        this.pickerValue = '';
    }
    ngOnInit() {
        this.buildAppointments();
    }
    // Rebuild the whole list from the store - run on load and after a reschedule so the row
    // moves to its new date slot and the status badge/counts refresh.
    buildAppointments() {
        const data = src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__.InquiryStore.snapshot();
        // A property counts as visited if a site visit was recorded for it (persisted in the
        // visit log) or the in-memory note still carries a visit date.
        const visited = {};
        src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__.VisitLog.entries(data).forEach(v => { visited[v.id] = true; });
        const today = this.todayISO();
        const upcoming = [];
        const past = [];
        data.inquiries.forEach(inquiry => {
            const note = data.notes[inquiry.id] || {};
            if (!note.appointmentDate) return;
            const status = this.statusFor(note, visited[inquiry.id], today);
            const meta = src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__.STATUS_TILES.find(tile => tile.name === note.status) || src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__.STATUS_TILES[0];
            const entry = {
                id: inquiry.id,
                customerName: note.customerName || 'New inquiry',
                locationAddress: note.locationAddress || 'Location not set',
                day: this.dayLabel(note.appointmentDate),
                month: this.monthLabel(note.appointmentDate),
                time: note.appointmentTime || 'Not set',
                stage: note.pipelineStage || '—',
                status: status,
                statusClass: status.toLowerCase(),
                sortKey: note.appointmentDate + ' ' + (note.appointmentTime || ''),
                prospectStatus: note.status || meta.name,
                swatch: meta.swatch,
                colour: meta.colour,
                appointmentDate: note.appointmentDate,
                appointmentTime: note.appointmentTime || ''
            };
            (note.appointmentDate >= today ? upcoming : past).push(entry);
        });
        // Soonest upcoming first, then most recent past first.
        upcoming.sort((a, b) => a.sortKey.localeCompare(b.sortKey));
        past.sort((a, b) => b.sortKey.localeCompare(a.sortKey));
        this.appointments = upcoming.concat(past);
        this.appointmentCount = this.appointments.length;
        this.statusCounts = { Scheduled: 0, Completed: 0, Missed: 0 };
        this.appointments.forEach(a => { this.statusCounts[a.status] = (this.statusCounts[a.status] || 0) + 1; });
        this.nextLabel = upcoming.length
            ? 'Next up: ' + upcoming[0].day + ' ' + upcoming[0].month
            : (past.length ? 'Last: ' + past[0].day + ' ' + past[0].month : 'No appointments yet');
    }
    toggleStatusMenu(id) {
        this.openStatusId = this.openStatusId === id ? null : id;
    }
    // Tapping a status tile sets the prospect's status. Follow up and Reschedule also open the
    // date+time picker so the rep can set the new appointment time.
    pickStatus(appt, tile) {
        this.openStatusId = null;
        const data = src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__.InquiryStore.snapshot();
        const note = data.notes[appt.id];
        if (note) {
            note.status = tile.name;
            note.statusClass = 'status_' + tile.colour;
            note.colour = tile.colour;
        }
        appt.prospectStatus = tile.name;
        appt.swatch = tile.swatch;
        appt.colour = tile.colour;
        if (tile.name === 'Follow up' || tile.name === 'Reschedule') {
            this.rescheduleId = appt.id;
            this.rescheduleMode = tile.name;
            this.rescheduleName = appt.customerName;
            const base = appt.appointmentDate && appt.appointmentTime
                ? appt.appointmentDate + 'T' + appt.appointmentTime
                : (this.todayISO() + 'T09:00');
            this.pickerValue = base.length >= 16 ? base.slice(0, 16) + ':00' : base + ':00';
        }
    }
    onPickerChange(ev) {
        this.pickerValue = ev.detail && ev.detail.value ? ev.detail.value : this.pickerValue;
    }
    closeReschedule() {
        this.rescheduleId = null;
        this.rescheduleMode = '';
        this.rescheduleName = '';
        this.pickerValue = '';
    }
    // Save the picked date+time onto the prospect's note, then rebuild so the row jumps to its
    // new slot and the status badge recomputes.
    saveReschedule() {
        if (!this.pickerValue || !this.rescheduleId) {
            this.closeReschedule();
            return;
        }
        const date = this.pickerValue.slice(0, 10);
        const time = this.pickerValue.slice(11, 16);
        const data = src_app_inquiry_store__WEBPACK_IMPORTED_MODULE_0__.InquiryStore.snapshot();
        const note = data.notes[this.rescheduleId];
        if (note) {
            note.appointmentDate = date;
            note.appointmentTime = time;
        }
        this.closeReschedule();
        this.buildAppointments();
    }
    // Scheduled = today or later. A past appointment is Completed when a site visit was
    // recorded for the property, otherwise Missed.
    statusFor(note, visited, today) {
        if (note.appointmentDate >= today) return 'Scheduled';
        if (note.visitDate || visited) return 'Completed';
        return 'Missed';
    }
    todayISO() {
        const d = new Date();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return d.getFullYear() + '-' + m + '-' + day;
    }
    dayLabel(isoDate) {
        return isoDate ? String(parseInt(isoDate.slice(8, 10), 10)) : '';
    }
    monthLabel(isoDate) {
        const month = isoDate ? parseInt(isoDate.slice(5, 7), 10) : 0;
        return month ? MONTHS[month - 1] : '';
    }
};
SiteVisitsPage = (0,tslib__WEBPACK_IMPORTED_MODULE_2__.__decorate)([
    (0,_angular_core__WEBPACK_IMPORTED_MODULE_1__.Component)({
        selector: 'app-site-visits',
        template: template,
        styles: [styles]
    })
], SiteVisitsPage);



/***/ })

}]);
