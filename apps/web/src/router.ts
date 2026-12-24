import { createRouter, createWebHistory } from "vue-router";

import { refresh, state } from "./session.js";
import AccountView from "./views/AccountView.vue";
import AdministratorsView from "./views/AdministratorsView.vue";
import AgentsView from "./views/AgentsView.vue";
import AuditLogView from "./views/AuditLogView.vue";
import DatabasesView from "./views/DatabasesView.vue";
import FirstSettingsView from "./views/FirstSettingsView.vue";
import InvitationView from "./views/InvitationView.vue";
import KeySetupView from "./views/KeySetupView.vue";
import NotFoundView from "./views/NotFoundView.vue";
import OverviewView from "./views/OverviewView.vue";
import RestoreView from "./views/RestoreView.vue";
import ProcedureScreen from "./views/ProcedureScreen.vue";
import ProtectView from "./views/ProtectView.vue";
import RefusedView from "./views/RefusedView.vue";
import RescueFileView from "./views/RescueFileView.vue";
import RestoreDatabaseView from "./views/RestoreDatabaseView.vue";
import SettingsView from "./views/SettingsView.vue";
import SetupView from "./views/SetupView.vue";
import SignInView from "./views/SignInView.vue";

declare module "vue-router" {
  interface RouteMeta {
    /** Open without a session. */
    public?: boolean;
    /** The gallery of the kit: open before the setup and without a session, in development only. */
    gallery?: boolean;
  }
}

export const router = createRouter({
  history: createWebHistory(),
  routes: [
    { path: "/", name: "overview", component: OverviewView },
    { path: "/setup", name: "setup", component: SetupView, meta: { public: true } },
    { path: "/setup/restore", name: "restore", component: RestoreView, meta: { public: true } },
    { path: "/sign-in", name: "sign-in", component: SignInView, meta: { public: true } },
    { path: "/invitation", name: "invitation", component: InvitationView, meta: { public: true } },
    { path: "/start-up", name: "refused", component: RefusedView, meta: { public: true } },
    { path: "/databases", name: "databases", component: DatabasesView },
    { path: "/databases/manual/protect", name: "protect-manual", component: ProtectView },
    { path: "/databases/:ref/protect", name: "protect", component: ProtectView },
    { path: "/databases/:id/restore", name: "restore-database", component: RestoreDatabaseView },
    { path: "/procedures/:id", name: "procedure", component: ProcedureScreen },
    { path: "/agents", name: "agents", component: AgentsView },
    { path: "/administrators", name: "administrators", component: AdministratorsView },
    { path: "/audit-log", name: "audit-log", component: AuditLogView },
    { path: "/account", name: "account", component: AccountView },
    { path: "/settings", name: "settings", component: SettingsView },
    { path: "/keys/setup", name: "key-setup", component: KeySetupView },
    { path: "/keys/rescue-file", name: "rescue-file", component: RescueFileView },
    { path: "/first-settings", name: "first-settings", component: FirstSettingsView },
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
  // Before the first account, the installation is set up anew, or from its tool backups.
  if (state.status?.setupRequired === true) {
    return to.name === "setup" || to.name === "restore" ? true : { name: "setup" };
  }
  if (to.name === "setup" || to.name === "restore") {
    return { name: state.session === undefined ? "sign-in" : "overview" };
  }
  if (to.meta.public === true) {
    return to.name === "sign-in" && state.session !== undefined ? { name: "overview" } : true;
  }
  if (state.session === undefined) {
    return { name: "sign-in" };
  }
  // The first visit goes on until the keys are in place: the account key of this administrator, then the master key
  // of the installation, in its rescue file. Each step checks what is done, so that a visit cut short resumes where
  // it stopped. The first settings can wait: their page leads to the overview, which offers them again.
  const installation = state.installation;
  if (installation !== undefined && !installation.accountKey) {
    return to.name === "key-setup" ? true : { name: "key-setup" };
  }
  if (installation?.masterKey === "missing") {
    return to.name === "rescue-file" ? true : { name: "rescue-file" };
  }
  if (to.name === "key-setup" || to.name === "rescue-file") {
    return { name: "overview" };
  }
  return true;
});
