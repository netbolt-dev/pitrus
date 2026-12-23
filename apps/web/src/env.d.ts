declare module "*.vue" {
  import type { DefineComponent } from "vue";

  const component: DefineComponent;
  export default component;
}

/** The address of the project's website, which Vite takes from apps/site/.vitepress/site.ts (docs/adr/0051). */
declare const __PITRUS_SITE_URL__: string;
