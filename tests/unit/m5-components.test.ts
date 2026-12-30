import { describe, expect, it } from 'vitest';
import type { S3Client } from '@aws-sdk/client-s3';
import { createHash } from 'node:crypto';
import {
  ACL_CONTROLLABLE_PERMISSIONS,
  ACL_RESOURCE_TYPES,
  ARTIFACT_CONTENT_TYPE_PATTERN,
  ARTIFACT_DEFAULTS,
  ARTIFACT_NAME_PATTERN,
  ARTIFACT_SHA256_PATTERN,
  ARTIFACT_TYPE_PATTERN,
  HUMAN_ONLY_PERMISSIONS,
  PERMISSIONS,
  SYSTEM_ROLE_DEFINITIONS,
  SYSTEM_ROLES,
} from '@relayforge/ack-core';
import {
  contentDispositionFor,
  type ObjectStorage,
} from '../../applications/relayforge-engineering/backend/src/artifacts/storage/object-storage';
import { InMemoryObjectStorage } from '../../applications/relayforge-engineering/backend/src/artifacts/storage/in-memory-object-storage';
import {
  S3ObjectStorage,
  type S3StorageConfig,
} from '../../applications/relayforge-engineering/backend/src/artifacts/storage/s3-object-storage';
import {
  createObjectStorage,
  loadObjectStorageSettings,
} from '../../applications/relayforge-engineering/backend/src/artifacts/storage/storage.config';

const S3_CONFIG: S3StorageConfig = {
  endpoint: 'http://localhost:9000',
  region: 'us-east-1',
  bucket: 'relayforge-artifacts',
  accessKeyId: 'relayforge',
  secretAccessKey: 'relayforge-dev-secret',
  forcePathStyle: true,
};

describe('M5 permission and ACL baseline', () => {
  it('exposes 39 permissions and 78 role grants with M5 artifact mappings', () => {
    expect(Object.keys(PERMISSIONS)).toHaveLength(39);
    const grants = SYSTEM_ROLE_DEFINITIONS.reduce((sum, role) => sum + role.permissions.length, 0);
    expect(grants).toBe(78);
    const role = (key: string) =>
      SYSTEM_ROLE_DEFINITIONS.find((entry) => entry.key === key)?.permissions ?? [];
    const admin = role(SYSTEM_ROLES.PROJECT_ADMIN);
    const member = role(SYSTEM_ROLES.PROJECT_MEMBER);
    const viewer = role(SYSTEM_ROLES.PROJECT_VIEWER);
    expect(admin).toEqual(
      expect.arrayContaining([
        PERMISSIONS.ARTIFACT_READ,
        PERMISSIONS.ARTIFACT_CREATE,
        PERMISSIONS.ARTIFACT_MANAGE,
      ]),
    );
    expect(member).toEqual(
      expect.arrayContaining([PERMISSIONS.ARTIFACT_READ, PERMISSIONS.ARTIFACT_CREATE]),
    );
    expect(member).not.toContain(PERMISSIONS.ARTIFACT_MANAGE);
    expect(viewer).toContain(PERMISSIONS.ARTIFACT_READ);
    expect(viewer).not.toContain(PERMISSIONS.ARTIFACT_CREATE);
    expect(viewer).not.toContain(PERMISSIONS.ARTIFACT_MANAGE);
  });

  it('keeps artifact operations agent-capable and read ACL-controllable', () => {
    for (const permission of [
      PERMISSIONS.ARTIFACT_READ,
      PERMISSIONS.ARTIFACT_CREATE,
      PERMISSIONS.ARTIFACT_MANAGE,
    ]) {
      expect(HUMAN_ONLY_PERMISSIONS).not.toContain(permission);
    }
    expect(ACL_RESOURCE_TYPES).toContain('artifact');
    expect(ACL_CONTROLLABLE_PERMISSIONS).toContain(PERMISSIONS.ARTIFACT_READ);
    expect(ACL_CONTROLLABLE_PERMISSIONS).not.toContain(PERMISSIONS.ARTIFACT_CREATE);
  });

  it('constrains artifact metadata patterns (untrusted display names and MIME types)', () => {
    expect(ARTIFACT_NAME_PATTERN.test('evidence-log.txt')).toBe(true);
    expect(ARTIFACT_NAME_PATTERN.test('证据 日志.txt')).toBe(true);
    expect(ARTIFACT_NAME_PATTERN.test('bad\nname')).toBe(false);
    expect(ARTIFACT_NAME_PATTERN.test('')).toBe(false);
    expect(ARTIFACT_NAME_PATTERN.test('x'.repeat(256))).toBe(false);
    expect(ARTIFACT_CONTENT_TYPE_PATTERN.test('text/plain')).toBe(true);
    expect(ARTIFACT_CONTENT_TYPE_PATTERN.test('application/vnd.api+json')).toBe(true);
    expect(ARTIFACT_CONTENT_TYPE_PATTERN.test('text/plain; charset=utf-8')).toBe(false);
    expect(ARTIFACT_CONTENT_TYPE_PATTERN.test('not-a-mime')).toBe(false);
    expect(ARTIFACT_SHA256_PATTERN.test('a'.repeat(64))).toBe(true);
    expect(ARTIFACT_SHA256_PATTERN.test('A'.repeat(64))).toBe(false);
    expect(ARTIFACT_SHA256_PATTERN.test('a'.repeat(63))).toBe(false);
    expect(ARTIFACT_TYPE_PATTERN.test('relayforge.engineering.test-report')).toBe(true);
    expect(ARTIFACT_TYPE_PATTERN.test('Bad Type')).toBe(false);
    expect(ARTIFACT_DEFAULTS.maxBytes).toBe(100 * 1024 * 1024);
  });
});

describe('Object storage configuration', () => {
  it('defaults to the in-memory driver in tests and s3 elsewhere', () => {
    expect(loadObjectStorageSettings({ NODE_ENV: 'test' }).driver).toBe('memory');
    expect(loadObjectStorageSettings({ NODE_ENV: 'production' }).driver).toBe('s3');
    expect(
      loadObjectStorageSettings({ NODE_ENV: 'production', ARTIFACT_STORAGE_DRIVER: 'memory' })
        .driver,
    ).toBe('memory');
    expect(
      loadObjectStorageSettings({ NODE_ENV: 'test', ARTIFACT_STORAGE_DRIVER: 's3' }).driver,
    ).toBe('s3');
    expect(createObjectStorage({ NODE_ENV: 'test' })).toBeInstanceOf(InMemoryObjectStorage);
  });

  it('reads S3 settings from environment with safe local defaults', () => {
    const defaults = loadObjectStorageSettings({ NODE_ENV: 'test' }).s3;
    expect(defaults).toEqual({
      endpoint: 'http://localhost:9000',
      region: 'us-east-1',
      bucket: 'relayforge-artifacts',
      accessKeyId: 'relayforge',
      secretAccessKey: 'relayforge-dev-secret',
      forcePathStyle: true,
      autoCreateBucket: false,
    });
    const custom = loadObjectStorageSettings({
      NODE_ENV: 'test',
      S3_ENDPOINT: 'https://s3.example.test',
      S3_REGION: 'eu-west-1',
      S3_BUCKET: 'custom-bucket',
      S3_ACCESS_KEY: 'ak',
      S3_SECRET_KEY: 'sk',
      S3_FORCE_PATH_STYLE: 'false',
      S3_AUTO_CREATE_BUCKET: 'true',
    }).s3;
    expect(custom).toEqual({
      endpoint: 'https://s3.example.test',
      region: 'eu-west-1',
      bucket: 'custom-bucket',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      forcePathStyle: false,
      autoCreateBucket: true,
    });
  });
});

describe('InMemoryObjectStorage', () => {
  it('stores bytes, streams a digest and deletes objects', async () => {
    const storage: ObjectStorage = new InMemoryObjectStorage();
    const bytes = Buffer.from('evidence bytes', 'utf8');
    const expected = createHash('sha256').update(bytes).digest('hex');

    expect(await storage.headObject('k1')).toBeNull();
    expect(await storage.digestObject('k1')).toBeNull();

    const upload = await storage.createUploadUrl({
      key: 'k1',
      contentType: 'text/plain',
      expiresInSeconds: 900,
    });
    expect(upload.url).toContain('X-Amz-Expires=900');
    expect(upload.headers).toEqual({ 'Content-Type': 'text/plain' });

    (storage as InMemoryObjectStorage).putObject('k1', bytes, 'text/plain');
    expect(await storage.headObject('k1')).toEqual({
      sizeBytes: bytes.length,
      contentType: 'text/plain',
    });
    expect(await storage.digestObject('k1')).toEqual({ sha256: expected, sizeBytes: bytes.length });

    const download = await storage.createDownloadUrl({
      key: 'k1',
      fileName: 'evidence.bin',
      contentType: 'text/plain',
      expiresInSeconds: 300,
    });
    expect(download.url).toContain('X-Amz-Expires=300');

    await storage.deleteObject('k1');
    expect(await storage.headObject('k1')).toBeNull();
  });
});

describe('S3ObjectStorage', () => {
  it('signs short-lived upload URLs with the content type and server-side key', async () => {
    const storage = new S3ObjectStorage(S3_CONFIG);
    const ticket = await storage.createUploadUrl({
      key: 'projects/p1/artifacts/a1',
      contentType: 'text/plain',
      expiresInSeconds: 900,
    });
    const decoded = decodeURIComponent(ticket.url);
    expect(
      ticket.url.startsWith('http://localhost:9000/relayforge-artifacts/projects/p1/artifacts/a1'),
    ).toBe(true);
    expect(decoded).toContain('X-Amz-Expires=900');
    expect(ticket.url).toContain('X-Amz-Signature=');
    // Content-Type is part of the signature, so the PUT must use the declared type.
    expect(decoded).toContain('X-Amz-SignedHeaders=content-type;host');
    // No checksum of the empty body is baked into the presigned URL.
    expect(decoded).not.toContain('x-amz-checksum-crc32');
    expect(ticket.headers).toEqual({ 'Content-Type': 'text/plain' });
    expect(ticket.expiresAt.getTime()).toBeGreaterThan(Date.now() + 890_000);
  });

  it('signs download URLs as attachment with the original filename', async () => {
    const storage = new S3ObjectStorage(S3_CONFIG);
    const ticket = await storage.createDownloadUrl({
      key: 'projects/p1/artifacts/a1',
      fileName: 'evidence "报告".log',
      contentType: 'text/plain',
      expiresInSeconds: 300,
    });
    const decoded = decodeURIComponent(ticket.url);
    expect(decoded).toContain('X-Amz-Expires=300');
    expect(decoded).toContain('response-content-disposition=attachment');
    expect(decoded).toContain('filename*=UTF-8');
    expect(decoded).toContain('response-content-type=text/plain');
    expect(ticket.url.startsWith('http://localhost:9000/relayforge-artifacts/')).toBe(true);
  });

  it('escapes header-sensitive characters in Content-Disposition', () => {
    expect(contentDispositionFor('plain.txt')).toBe(
      `attachment; filename="plain.txt"; filename*=UTF-8''plain.txt`,
    );
    const unicode = contentDispositionFor('证据 "a".pdf');
    expect(unicode).toContain('filename="__ _a_.pdf"');
    expect(unicode).toContain(encodeURIComponent('证据 "a".pdf'));
    expect(unicode).not.toContain('\n');
  });

  it('streams objects for digest, maps missing objects to null and deletes by key', async () => {
    const calls: { name: string; input: Record<string, unknown> }[] = [];
    const fake = {
      send: async (command: {
        constructor: { name: string };
        input: Record<string, unknown>;
      }): Promise<unknown> => {
        calls.push({ name: command.constructor.name, input: command.input });
        if (command.constructor.name === 'HeadObjectCommand') {
          return { ContentLength: 11, ContentType: 'text/plain' };
        }
        if (command.constructor.name === 'GetObjectCommand') {
          return {
            Body: (async function* () {
              yield Buffer.from('hello ');
              yield Buffer.from('world', 'utf8');
            })(),
          };
        }
        return {};
      },
    } as unknown as S3Client;
    const storage = new S3ObjectStorage(S3_CONFIG, fake);

    expect(await storage.headObject('k1')).toEqual({ sizeBytes: 11, contentType: 'text/plain' });
    expect(await storage.digestObject('k1')).toEqual({
      sha256: createHash('sha256').update('hello world').digest('hex'),
      sizeBytes: 11,
    });
    await storage.deleteObject('k1');
    expect(calls.map((call) => call.name)).toEqual([
      'HeadObjectCommand',
      'GetObjectCommand',
      'DeleteObjectCommand',
    ]);
    for (const call of calls) {
      expect(call.input.Bucket).toBe('relayforge-artifacts');
      expect(call.input.Key).toBe('k1');
    }
  });

  it('auto-creates the bucket once when enabled for local development', async () => {
    const calls: string[] = [];
    const fake = {
      send: async (command: { constructor: { name: string } }): Promise<unknown> => {
        calls.push(command.constructor.name);
        if (command.constructor.name === 'HeadBucketCommand') {
          throw Object.assign(new Error('missing'), {
            name: 'NotFound',
            $metadata: { httpStatusCode: 404 },
          });
        }
        return {};
      },
    } as unknown as S3Client;
    const storage = new S3ObjectStorage({ ...S3_CONFIG, autoCreateBucket: true }, fake);
    const ensureBucket = (): Promise<void> =>
      (storage as unknown as { ensureBucket(): Promise<void> }).ensureBucket();
    await Promise.all([ensureBucket(), ensureBucket()]);
    await ensureBucket();
    expect(calls).toEqual(['HeadBucketCommand', 'CreateBucketCommand']);
  });

  it('does not probe the bucket unless auto-creation is enabled', async () => {
    const calls: string[] = [];
    const fake = {
      send: async (command: { constructor: { name: string } }): Promise<unknown> => {
        calls.push(command.constructor.name);
        return {};
      },
    } as unknown as S3Client;
    const storage = new S3ObjectStorage(S3_CONFIG, fake);
    await (storage as unknown as { ensureBucket(): Promise<void> }).ensureBucket();
    expect(calls).toEqual([]);
  });

  it('treats missing S3 objects as null', async () => {
    const notFound = Object.assign(new Error('missing'), {
      name: 'NotFound',
      $metadata: { httpStatusCode: 404 },
    });
    const fake = {
      send: async () => {
        throw notFound;
      },
    } as unknown as S3Client;
    const storage = new S3ObjectStorage(S3_CONFIG, fake);
    expect(await storage.headObject('missing')).toBeNull();
    expect(await storage.digestObject('missing')).toBeNull();
  });

  it('probes bucket health and reports versioning status without throwing', async () => {
    const commands: string[] = [];
    const healthy = {
      send: async (command: { constructor: { name: string } }) => {
        commands.push(command.constructor.name);
        if (command.constructor.name === 'GetBucketVersioningCommand') {
          return { Status: 'Enabled' };
        }
        return {};
      },
    } as unknown as S3Client;
    const storage = new S3ObjectStorage(S3_CONFIG, healthy);
    expect(await storage.checkHealth()).toEqual({ ok: true, versioning: 'Enabled' });
    expect(commands).toEqual(['HeadBucketCommand', 'GetBucketVersioningCommand']);

    const unversioned = {
      send: async (command: { constructor: { name: string } }) => {
        if (command.constructor.name === 'GetBucketVersioningCommand') return {};
        return {};
      },
    } as unknown as S3Client;
    expect(await new S3ObjectStorage(S3_CONFIG, unversioned).checkHealth()).toEqual({
      ok: true,
      versioning: 'Disabled',
    });

    const versioningDenied = {
      send: async (command: { constructor: { name: string } }) => {
        if (command.constructor.name === 'GetBucketVersioningCommand') {
          throw new Error('AccessDenied');
        }
        return {};
      },
    } as unknown as S3Client;
    expect(await new S3ObjectStorage(S3_CONFIG, versioningDenied).checkHealth()).toEqual({
      ok: true,
      versioning: null,
    });

    const unreachable = {
      send: async () => {
        throw new Error('connect ECONNREFUSED');
      },
    } as unknown as S3Client;
    expect(await new S3ObjectStorage(S3_CONFIG, unreachable).checkHealth()).toEqual({
      ok: false,
      detail: 'connect ECONNREFUSED',
    });

    expect(await new InMemoryObjectStorage().checkHealth()).toEqual({
      ok: true,
      versioning: 'in-memory',
    });
  });
});

describe('bounded object buffer reads (M7 structured reports)', () => {
  it('reads in-memory objects up to the size cap', async () => {
    const storage = new InMemoryObjectStorage();
    storage.putObject('report.json', Buffer.from('{"ok":true}', 'utf8'), 'application/json');
    const buffer = await storage.getObjectBuffer('report.json', 1024);
    expect(buffer?.toString('utf8')).toBe('{"ok":true}');
    expect(await storage.getObjectBuffer('missing.json', 1024)).toBeNull();
    await expect(storage.getObjectBuffer('report.json', 4)).rejects.toThrow(
      'exceeds maximum allowed size',
    );
  });

  it('streams S3 objects with a hard byte cap and maps missing keys to null', async () => {
    const fake = {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        if (command.input.Key === 'missing') {
          throw Object.assign(new Error('NoSuchKey'), { name: 'NoSuchKey' });
        }
        return {
          Body: (async function* () {
            yield Buffer.from('{"status":', 'utf8');
            yield Buffer.from('"passed"}', 'utf8');
          })(),
        };
      },
    } as unknown as S3Client;
    const storage = new S3ObjectStorage(S3_CONFIG, fake);
    const buffer = await storage.getObjectBuffer('report', 1024);
    expect(buffer?.toString('utf8')).toBe('{"status":"passed"}');
    expect(await storage.getObjectBuffer('missing', 1024)).toBeNull();
    await expect(storage.getObjectBuffer('report', 8)).rejects.toThrow(
      'exceeds maximum allowed size',
    );
  });

  it('copies a staging object to its final key and returns the storage version id', async () => {
    const commands: { constructor: { name: string }; input: Record<string, unknown> }[] = [];
    const client = {
      send: async (command: { constructor: { name: string }; input: Record<string, unknown> }) => {
        commands.push(command);
        return { VersionId: 's3-version-1' };
      },
    } as unknown as S3Client;
    const storage = new S3ObjectStorage(S3_CONFIG, client);
    expect(await storage.copyObject('projects/p/staging/a b', 'projects/p/artifacts/a b')).toEqual({
      versionId: 's3-version-1',
    });
    expect(commands[0]?.constructor.name).toBe('CopyObjectCommand');
    expect(commands[0]?.input).toMatchObject({
      Bucket: 'relayforge-artifacts',
      Key: 'projects/p/artifacts/a b',
      CopySource: 'relayforge-artifacts/projects/p/staging/a%20b',
    });
    const noVersion = { send: async () => ({}) } as unknown as S3Client;
    expect(await new S3ObjectStorage(S3_CONFIG, noVersion).copyObject('a', 'b')).toEqual({
      versionId: null,
    });
  });

  it('returns null for an empty S3 body and rethrows unexpected S3 errors', async () => {
    const emptyBody = {
      send: async () => ({ Body: undefined }),
    } as unknown as S3Client;
    expect(await new S3ObjectStorage(S3_CONFIG, emptyBody).getObjectBuffer('k', 10)).toBeNull();

    const denied = Object.assign(new Error('denied'), { name: 'AccessDenied' });
    const failing = {
      send: async () => {
        throw denied;
      },
    } as unknown as S3Client;
    await expect(new S3ObjectStorage(S3_CONFIG, failing).getObjectBuffer('k', 10)).rejects.toThrow(
      'denied',
    );
  });
});
