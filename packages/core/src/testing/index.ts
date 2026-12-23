// Fakes of the two seams and their contracts, for the tests of the core and of the other packages:
// `import { FakePlatform } from "@pitrus/core/testing"`. Never imported by code that ships.
export { type ContractCheck, ContractViolation, ensure } from "./contract.js";
export { engineContract, type EngineContractSubject, type StartupSample } from "./engine-contract.js";
export {
  FAKE_CAPABILITIES,
  FAKE_COMMAND_SETTINGS,
  FAKE_COPY_BACK_CHECK,
  FAKE_COPY_BACK_FINDINGS,
  fakeCopyBackCheckOutput,
  FakeEngine,
  FakeEngineDatabase,
  type FakeEngineOptions,
  fakeWorkingSettingsOutput,
} from "./fake-engine.js";
export {
  type FakeAgent,
  type FakeDatabase,
  FakeInterruption,
  type FakeJob,
  FakeScriptError,
  FakePlatform,
  type FakePlatformOptions,
} from "./fake-platform.js";
export { MemoryObjectStorage } from "./memory-object-storage.js";
export { objectStorageContract, type ObjectStorageContractSubject } from "./object-storage-contract.js";
export { platformContract, type PlatformContractSubject } from "./platform-contract.js";
