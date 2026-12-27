import { InMemoryObjectStorage } from './in-memory-object-storage';
import type { ObjectStorage } from './object-storage';
import { S3ObjectStorage, type S3StorageConfig } from './s3-object-storage';

export type ObjectStorageDriver = 'memory' | 's3';

export interface ObjectStorageSettings {
  driver: ObjectStorageDriver;
  s3: S3StorageConfig;
}

/**
 * Resolves object storage configuration (ADR-0009). Tests default to the
 * in-memory driver so the suite stays deterministic and offline; every other
 * environment defaults to S3-compatible storage (MinIO locally). Defaults below
 * mirror `.env.example` and docker-compose for local development only.
 */
export function loadObjectStorageSettings(
  env: NodeJS.ProcessEnv = process.env,
): ObjectStorageSettings {
  const requested = env.ARTIFACT_STORAGE_DRIVER?.toLowerCase();
  const driver: ObjectStorageDriver =
    requested === 'memory' || requested === 's3'
      ? requested
      : env.NODE_ENV === 'test'
        ? 'memory'
        : 's3';
  return {
    driver,
    s3: {
      endpoint: env.S3_ENDPOINT ?? 'http://localhost:9000',
      region: env.S3_REGION ?? 'us-east-1',
      bucket: env.S3_BUCKET ?? 'relayforge-artifacts',
      accessKeyId: env.S3_ACCESS_KEY ?? 'relayforge',
      secretAccessKey: env.S3_SECRET_KEY ?? 'relayforge-dev-secret',
      forcePathStyle: env.S3_FORCE_PATH_STYLE !== 'false',
      autoCreateBucket: env.S3_AUTO_CREATE_BUCKET === 'true',
    },
  };
}

export function createObjectStorage(env: NodeJS.ProcessEnv = process.env): ObjectStorage {
  const settings = loadObjectStorageSettings(env);
  if (settings.driver === 'memory') return new InMemoryObjectStorage();
  return new S3ObjectStorage(settings.s3);
}
