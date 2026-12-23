// The object storage port for S3-compatible buckets (docs/adr/0017-agent-capture-upload-and-s3-storage.md).

export {
  accessPolicy,
  type AccessPolicyInput,
  type KeyHolder,
  lifecycleConfiguration,
  readLifecycleRules,
  readObjectLockDays,
  readVersioning,
} from "./bucket-documents.js";
export {
  KEY_CHECK_KEY,
  MAX_PARTS,
  MIN_PART_BYTES,
  type PutOptions,
  S3ObjectStorage,
  S3StorageError,
  type S3StorageOptions,
} from "./s3-object-storage.js";
