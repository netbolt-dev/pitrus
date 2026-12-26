// The platform seam for Dokploy (docs/adr/0005-platform-seam.md, docs/adr/0014-dokploy-adapter.md).

export {
  ADAPTER_ROUTES,
  type AdapterRoute,
  DokployClient,
  type DokployClientOptions,
  DokployError,
  type GetRoute,
  type PostRoute,
  type Route,
  dokployFetch,
  type Fetch,
} from "./client.js";
export { MAX_COMPOSE_BYTES } from "./compose-file.js";
export { CreatedServiceHidden } from "./creations.js";
export {
  dokployLockName,
  type FolderLockOptions,
  processAlive,
  SHARED_LOCK_WAIT_MS,
  withFolderLock,
} from "./folder-lock.js";
export { GENERATED_FROM } from "./generated/routes.js";
export { PANEL_SERVER } from "./names.js";
export { DokployPlatform, type DokployPlatformOptions, MESSAGES } from "./platform.js";
export { DokployKeyRefused } from "./resources.js";
export { DEFAULT_TIMINGS, type DokployTimings, DokploySession } from "./session.js";
export {
  type DokployVersion,
  readDokployVersion,
  releaseTag,
  SUPPORTED_DOKPLOY_RELEASES,
  supportsRelease,
} from "./version.js";
