#!/usr/bin/env node
/**
 * Real S3-compatible verification (Phase 4 / RF-015).
 *
 * Exercises the compiled production S3 adapter against a real S3-compatible
 * server with bucket versioning (MinIO, VersityGW, AWS S3, ...):
 *   - bucket creation + versioning check (adapter checkHealth)
 *   - presigned PUT URL upload (staging)
 *   - HEAD + streaming SHA-256 digest
 *   - server-side CopyObject promotion returning a version id
 *   - immutability: replaying a presigned PUT to staging cannot alter the final object
 *   - presigned GET URL with Content-Disposition: attachment + UTF-8 filename
 *   - delete + missing-object handling
 *
 * Required env (same names as the app):
 *   S3_ENDPOINT      e.g. http://127.0.0.1:9000
 *   S3_ACCESS_KEY / S3_SECRET_KEY
 * Optional: S3_REGION (us-east-1), S3_BUCKET (unique per run by default)
 */
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const backendRoot = path.join(repoRoot, 'applications/relayforge-engineering/backend');
const adapterPath = path.join(backendRoot, 'dist/artifacts/storage/s3-object-storage.js');

function env(name) {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const endpoint = env('S3_ENDPOINT');
const accessKeyId = env('S3_ACCESS_KEY');
const secretAccessKey = env('S3_SECRET_KEY');
const region = process.env.S3_REGION ?? 'us-east-1';
const bucket = process.env.S3_BUCKET ?? `relayforge-smoke-${Date.now()}`;
const forcePathStyle = process.env.S3_FORCE_PATH_STYLE !== 'false';

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function assert(condition, message) {
  if (!condition) throw new Error(`assertion failed: ${message}`);
  console.log(`  ok  ${message}`);
}

async function main() {
  if (!existsSync(adapterPath)) {
    throw new Error(`Built adapter not found at ${adapterPath}; run "pnpm build" first`);
  }
  const requireBackend = createRequire(path.join(backendRoot, 'package.json'));
  const s3 = requireBackend('@aws-sdk/client-s3');
  const autoCreate = process.env.S3_AUTO_CREATE_BUCKET === 'true';
  const admin = new s3.S3Client({
    region,
    endpoint,
    forcePathStyle,
    credentials: { accessKeyId, secretAccessKey },
  });
  const mod = await import(pathToFileURL(adapterPath).href);
  const S3ObjectStorage = mod.S3ObjectStorage ?? mod.default?.S3ObjectStorage;
  if (!S3ObjectStorage) throw new Error('S3ObjectStorage export not found in built adapter');
  const storage = new S3ObjectStorage({
    endpoint,
    region,
    bucket,
    accessKeyId,
    secretAccessKey,
    forcePathStyle,
    autoCreateBucket: autoCreate,
  });

  if (autoCreate) {
    try {
      await admin.send(new s3.CreateBucketCommand({ Bucket: bucket }));
    } catch (error) {
      const name = error && typeof error === 'object' ? error.name : '';
      if (name !== 'BucketAlreadyOwnedByYou' && name !== 'BucketAlreadyExists') throw error;
    }
    await admin.send(
      new s3.PutBucketVersioningCommand({
        Bucket: bucket,
        VersioningConfiguration: { Status: 'Enabled' },
      }),
    );
  }
  const health = await storage.checkHealth();
  console.log(`  s3 checkHealth: ${JSON.stringify(health)}`);
  assert(health.ok, 'bucket reachable');
  assert(health.versioning === 'Enabled', 'bucket versioning is Enabled');

  const keyBase = `projects/smoke-${randomUUID()}`;
  const stagingKey = `${keyBase}/staging/${randomUUID()}`;
  const finalKey = `${keyBase}/artifacts/${randomUUID()}`;
  const original = Buffer.from('RelayForge real S3 smoke: immutable evidence bytes\n');
  const tampered = Buffer.from('RelayForge real S3 smoke: TAMPERED bytes\n');
  const originalSha = sha256(original);
  const tamperedSha = sha256(tampered);

  const upload = await storage.createUploadUrl({
    key: stagingKey,
    contentType: 'text/plain',
    expiresInSeconds: 120,
  });
  const put = await fetch(upload.url, {
    method: 'PUT',
    headers: upload.headers,
    body: original,
  });
  assert(put.ok, `presigned PUT staging upload succeeded (HTTP ${put.status})`);
  const head = await storage.headObject(stagingKey);
  assert(head?.sizeBytes === original.length, `headObject staging size=${head?.sizeBytes}`);
  const stagingDigest = await storage.digestObject(stagingKey);
  assert(stagingDigest?.sha256 === originalSha, 'digestObject staging matches SHA-256');

  const copied = await storage.copyObject(stagingKey, finalKey);
  console.log(`  copyObject versionId=${copied.versionId}`);
  assert(Boolean(copied.versionId), 'server-side copy returned a storage version id');
  assert(
    (await storage.digestObject(finalKey))?.sha256 === originalSha,
    'final object content matches the verified staging object',
  );

  // Replaying a fresh presigned URL for the staging key only overwrites staging;
  // the promoted immutable final object is never touched by client writes.
  const replayUpload = await storage.createUploadUrl({
    key: stagingKey,
    contentType: 'text/plain',
    expiresInSeconds: 120,
  });
  const replay = await fetch(replayUpload.url, {
    method: 'PUT',
    headers: replayUpload.headers,
    body: tampered,
  });
  assert(replay.ok, 'replayed staging PUT accepted (staging only)');
  assert(
    (await storage.digestObject(stagingKey))?.sha256 === tamperedSha,
    'staging object was overwritten by replay',
  );
  assert(
    (await storage.digestObject(finalKey))?.sha256 === originalSha,
    'immutable final object is unchanged after staging replay',
  );

  const download = await storage.createDownloadUrl({
    key: finalKey,
    fileName: '证据 report.txt',
    contentType: 'text/plain',
    expiresInSeconds: 120,
  });
  const downloaded = await fetch(download.url);
  assert(downloaded.ok, `presigned GET succeeded (HTTP ${downloaded.status})`);
  const disposition = downloaded.headers.get('content-disposition') ?? '';
  assert(
    disposition.toLowerCase().includes('attachment') && disposition.includes('filename*='),
    `download Content-Disposition is attachment with UTF-8 filename (${disposition.slice(0, 80)})`,
  );
  const bytes = Buffer.from(await downloaded.arrayBuffer());
  assert(
    sha256(bytes) === originalSha && bytes.length === original.length,
    'downloaded bytes match',
  );

  await storage.deleteObject(stagingKey);
  assert((await storage.headObject(stagingKey)) === null, 'staging object deleted');
  await storage.deleteObject(finalKey);
  assert((await storage.headObject(finalKey)) === null, 'final object deleted');

  console.log(
    `[s3-real-smoke] PASSED ${JSON.stringify({
      endpoint,
      bucket,
      versioning: health.versioning,
      versionId: copied.versionId,
      sha256: originalSha,
      bytes: original.length,
      immutableReplayVerified: true,
    })}`,
  );
  if (process.env.S3_SMOKE_CLEANUP_BUCKET === 'true') {
    try {
      await admin.send(new s3.DeleteBucketCommand({ Bucket: bucket }));
    } catch (error) {
      console.log(
        `[s3-real-smoke] bucket cleanup skipped: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}

main().catch((error) => {
  console.error(`[s3-real-smoke] FAILED: ${error instanceof Error ? error.stack : String(error)}`);
  process.exitCode = 1;
});
