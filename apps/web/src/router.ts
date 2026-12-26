import { createRouter, createWebHistory } from "vue-router";

import { visitGuard } from "./first-visit.js";
import { refresh, state } from "./session.js";
import AdministratorsView from "./views/AdministratorsView.vue";
import AgentsView from "./views/AgentsView.vue";
import AuditLogView from "./views/AuditLogView.vue";
import DatabasesView from "./views/DatabasesView.vue";
import InvitationView from "./views/InvitationView.vue";
import KeySetupView from "./views/KeySetupView.vue";
import LostView from "./views/LostView.vue";
import NotFoundView from "./views/NotFoundView.vue";
import OverviewView from "./views/OverviewView.vue";
import RecoverDoneView from "./views/RecoverDoneView.vue";
import RecoverView from "./views/RecoverView.vue";
import RecoverWayView from "./views/RecoverWayView.vue";
import RestoreView from "./views/RestoreView.vue";
import ProcedureScreen from "./views/ProcedureScreen.vue";
import ProtectView from "./views/ProtectView.vue";
import RefusedView from "./views/RefusedView.vue";
import RestoreDatabaseView from "./views/RestoreDatabaseView.vue";
import SecurityAddView from "./views/SecurityAddView.vue";
import SecurityPasswordView from "./views/SecurityPasswordView.vue";
import SecurityTotpView from "./views/SecurityTotpView.vue";
import SecurityView from "./views/SecurityView.vue";
import SecurityWaysView from "./views/SecurityWaysView.vue";
import SettingsView from "./views/SettingsView.vue";
import SetupAccountView from "./views/SetupAccountView.vue";
import SetupView from "./views/SetupView.vue";
import SignInView from "./views/SignInView.vue";
import UpdateView from "./views/UpdateView.vue";
import VisitAlertsView from "./views/VisitAlertsView.vue";
import VisitCodesView from "./views/VisitCodesView.vue";
import VisitDoneView from "./views/VisitDoneView.vue";
import VisitPlatformView from "./views/VisitPlatformView.vue";
import VisitRescueFileView from "./views/VisitRescueFileView.vue";
import VisitStorageView from "./views/VisitStorageView.vue";
import VisitView from "./views/VisitView.vue";

declare module "vue-router" {
  interface RouteMeta {
    /** Open without a session. */
    public?: boolean;
    /** A page of the first visit (docs/adr/0057): wide, and without the menu, which leads away from it. */
    visit?: boolean;
    /** The gallery of the kit: open before the setup and without a session, in development only. */
    gallery?: boolean;
  }
}

/** The pages open before the first account: the installation is set up anew, or from its tool backups. */
const BEFORE_SETUP = new Set(["setup", "setup-account", "restore"]);

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "overview", component: OverviewView },
    { path: "/setup", name: "setup", component: SetupView, meta: { public: true, visit: true } },
    { path: "/setup/account", name: "setup-account", component: SetupAccountView, meta: { public: true, visit: true } },
    { path: "/setup/restore", name: "restore", component: RestoreView, meta: { public: true } },
    { path: "/sign-in", name: "sign-in", component: SignInView, meta: { public: true } },
    // Getting back in (docs/adr/0057): open to anyone, up to the file; the rest to whoever signed in with one.
    { path: "/lost", name: "lost", component: LostView, meta: { public: true, visit: true } },
    { path: "/recover", name: "recover", component: RecoverView, meta: { public: true, visit: true } },
    { path: "/recover/way", name: "recover-way", component: RecoverWayView, meta: { visit: true } },
    { path: "/recover/done", name: "recover-done", component: RecoverDoneView, meta: { visit: true } },
    { path: "/invitation", name: "invitation", component: InvitationView, meta: { public: true, visit: true } },
    { path: "/start-up", name: "refused", component: RefusedView, meta: { public: true } },
    { path: "/databases", name: "databases", component: DatabasesView },
    { path: "/databases/manual/protect", name: "protect-manual", component: ProtectView },
    { path: "/databases/:ref/protect", name: "protect", component: ProtectView },
    { path: "/databases/:id/restore", name: "restore-database", component: RestoreDatabaseView },
    { path: "/procedures/:id", name: "procedure", component: ProcedureScreen },
    { path: "/agents", name: "agents", component: AgentsView },
    { path: "/administrators", name: "administrators", component: AdministratorsView },
    { path: "/audit-log", name: "audit-log", component: AuditLogView },
    { path: "/settings", name: "settings", component: SettingsView },
    { path: "/settings/update", name: "update", component: UpdateView },
    { path: "/settings/security", name: "security", component: SecurityView },
    { path: "/settings/security/ways", name: "security-ways", component: SecurityWaysView },
    { path: "/settings/security/ways/add", name: "security-add", component: SecurityAddView },
    { path: "/settings/security/password", name: "security-password", component: SecurityPasswordView },
    { path: "/settings/security/totp", name: "security-totp", component: SecurityTotpView },
    // Where these settings were before they were called the security.
    { path: "/account", redirect: { name: "security" } },
    { path: "/keys/setup", name: "key-setup", component: KeySetupView, meta: { visit: true } },
    { path: "/visit", name: "visit", component: VisitView, meta: { visit: true } },
    { path: "/visit/storage", name: "visit-storage", component: VisitStorageView, meta: { visit: true } },
    { path: "/visit/platform", name: "visit-platform", component: VisitPlatformView, meta: { visit: true } },
    { path: "/visit/rescue-file", name: "visit-rescue-file", component: VisitRescueFileView, meta: { visit: true } },
    { path: "/visit/alerts", name: "visit-alerts", component: VisitAlertsView, meta: { visit: true } },
    { path: "/visit/done", name: "visit-done", component: VisitDoneView, meta: { visit: true } },
    { path: "/visit/codes", name: "visit-codes", component: VisitCodesView, meta: { visit: true } },
    // The gallery of the kit (src/gallery) exists in development and in the build of the gallery only: in production,
    // Vite drops this branch, and the gallery with it.
    ...(import.meta.env.MODE === "production"
      ? []
      : [
          {
            path: "/gallery/:page?",
            name: "gallery",
            component: () => import("./gallery/GalleryView.vue"),
            meta: { public: true, gallery: true },
          },
        ]),
    { path: "/:path(.*)*", name: "not-found", component: NotFoundView, meta: { public: true } },
  ],
});

router.beforeEach(async (to) => {
  if (to.meta.gallery === true) {
    return true;
  }
  if (state.status === undefined) {
    await refresh().catch(() => undefined);
  }
  // A server that refused to start shows why, on every page, and nothing else (docs/adr/0038).
  if (state.status?.refused !== undefined) {
    return to.name === "refused" ? true : { name: "refused" };
  }
  if (to.name === "refused") {
    return { name: "overview" };
  }
  if (state.status?.setupRequired === true) {
    return BEFORE_SETUP.has(String(to.name)) ? true : { name: "setup" };
  }
  if (BEFORE_SETUP.has(String(to.name))) {
    return { name: state.session === undefined ? "sign-in" : "overview" };
  }
  if (to.meta.public === true) {
    return to.name === "sign-in" && state.session !== undefined ? { name: "overview" } : true;
  }
  if (state.session === undefined) {
    return { name: "sign-in" };
  }
  // Whoever signed in with a recovery code makes a new way in there, whatever the installation still lacks; for anyone
  // else, the page has nothing to give.
  if (to.name === "recover-way") {
    return state.session.method === "recovery_code" ? true : { name: "security" };
  }
  const installation = state.installation;
  if (installation === undefined) {
    return true;
  }
  // The first visit goes on until everything a backup needs is in place (first-visit.ts).
  const page = visitGuard(installation, String(to.name));
  return page === undefined ? true : { name: page };
});
