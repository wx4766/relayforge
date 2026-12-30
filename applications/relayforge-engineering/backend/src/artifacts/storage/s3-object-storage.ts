import {
  CopyObjectCommand,
  CreateBucketCommand,
  DeleteObjectCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  HeadBucketCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createHash } from 'node:crypto';
import {
  contentDispositionFor,
  type ObjectDigest,
  type ObjectHead,
  type ObjectStorage,
  type ObjectStorageHealth,
  type PresignedDownload,
  type PresignedUpload,
} from './object-storage';

export interface S3StorageConfig {
  endpoint: string;
  region: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  forcePathStyle: boolean;
  /** Local/dev convenience: create the bucket on first upload request. */
  autoCreateBucket?: boolean;
}

function isMissingObject(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    name?: string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchKey' ||
    candidate.Code === 'NoSuchKey' ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

/**
 * S3-compatible adapter (MinIO in local development, ADR-0009). Uploads and
 * downloads only ever use presigned URLs; bytes stream through the API process
 * for finalize verification, never for upload/download transport.
 */
export class S3ObjectStorage implements ObjectStorage {
  private readonly client: S3Client;
  private bucketPromise: Promise<void> | null = null;

  constructor(
    private readonly config: S3StorageConfig,
    client?: S3Client,
  ) {
    this.client =
      client ??
      new S3Client({
        region: config.region,
        endpoint: config.endpoint,
        forcePathStyle: config.forcePathStyle,
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
        // Presigned PUT/GET bodies are uploaded/downloaded by the client, so the
        // SDK must not bake a checksum of the empty request body into the URL
        // (newer AWS SDK versions do so by default and presigned uploads fail).
        requestChecksumCalculation: 'WHEN_REQUIRED',
        responseChecksumValidation: 'WHEN_REQUIRED',
      });
  }

  /**
   * Optionally ensures the configured bucket exists before the first upload
   * ticket is issued. Enabled for local development so a fresh S3-compatible
   * server works without a manual bucket-creation step.
   */
  private async ensureBucket(): Promise<void> {
    if (!this.config.autoCreateBucket) return;
    if (!this.bucketPromise) {
      this.bucketPromise = (async () => {
        try {
          await this.client.send(new HeadBucketCommand({ Bucket: this.config.bucket }));
        } catch (error) {
          const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata
            ?.httpStatusCode;
          const name = (error as { name?: string }).name;
          if (status === 404 || name === 'NotFound' || name === 'NoSuchBucket') {
            await this.client.send(new CreateBucketCommand({ Bucket: this.config.bucket }));
          }
        }
      })().catch((error: unknown) => {
        this.bucketPromise = null;
        throw error;
      });
    }
    await this.bucketPromise;
  }

  async createUploadUrl(input: {
    key: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<PresignedUpload> {
    await this.ensureBucket();
    const url = await getSignedUrl(
      this.client,
      new PutObjectCommand({
        Bucket: this.config.bucket,
        Key: input.key,
        ContentType: input.contentType,
      }),
      {
        expiresIn: input.expiresInSeconds,
        // Content-Type is unsigned by default in presigned URLs; sign it so the
        // client PUT must use the declared MIME type.
        signableHeaders: new Set(['content-type']),
      },
    );
    return {
      url,
      expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000),
      headers: { 'Content-Type': input.contentType },
    };
  }

  async createDownloadUrl(input: {
    key: string;
    fileName: string;
    contentType: string;
    expiresInSeconds: number;
  }): Promise<PresignedDownload> {
    const url = await getSignedUrl(
      this.client,
      new GetObjectCommand({
        Bucket: this.config.bucket,
        Key: input.key,
        ResponseContentType: input.contentType,
        ResponseContentDisposition: contentDispositionFor(input.fileName),
      }),
      { expiresIn: input.expiresInSeconds },
    );
    return { url, expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000) };
  }

  async copyObject(
    sourceKey: string,
    destinationKey: string,
  ): Promise<{ versionId: string | null }> {
    const encodedSource = `${encodeURIComponent(this.config.bucket)}/${sourceKey
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/')}`;
    const response = await this.client.send(
      new CopyObjectCommand({
        Bucket: this.config.bucket,
        Key: destinationKey,
        CopySource: encodedSource,
        MetadataDirective: 'COPY',
      }),
    );
    return { versionId: response.VersionId ?? null };
  }

  async headObject(key: string): Promise<ObjectHead | null> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      return {
        sizeBytes: response.ContentLength ?? 0,
        contentType: response.ContentType ?? null,
      };
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  }

  async digestObject(key: string): Promise<ObjectDigest | null> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      const body = response.Body as AsyncIterable<Uint8Array> | undefined;
      if (!body) return null;
      const hash = createHash('sha256');
      let sizeBytes = 0;
      for await (const chunk of body) {
        hash.update(chunk);
        sizeBytes += chunk.byteLength;
      }
      return { sha256: hash.digest('hex'), sizeBytes };
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  }

  async getObjectBuffer(key: string, maxBytes: number): Promise<Buffer | null> {
    try {
      const response = await this.client.send(
        new GetObjectCommand({ Bucket: this.config.bucket, Key: key }),
      );
      const body = response.Body as AsyncIterable<Uint8Array> | undefined;
      if (!body) return null;
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const chunk of body) {
        total += chunk.byteLength;
        if (total > maxBytes) {
          throw new Error(`Object exceeds maximum allowed size of ${maxBytes} bytes`);
        }
        chunks.push(Buffer.from(chunk));
      }
      return Buffer.concat(chunks, total);
    } catch (error) {
      if (isMissingObject(error)) return null;
      throw error;
    }
  }

  async deleteObject(key: string): Promise<void> {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.config.bucket, Key: key }));
  }

  async checkHealth(): Promise<ObjectStorageHealth> {
    try {
      await this.client.send(new HeadBucketCommand({ Bucket: this.config.bucket }));
    } catch (error) {
      return {
        ok: false,
        detail: error instanceof Error ? error.message : String(error),
      };
    }
    try {
      const versioning = await this.client.send(
        new GetBucketVersioningCommand({ Bucket: this.config.bucket }),
      );
      return { ok: true, versioning: versioning.Status ?? 'Disabled' };
    } catch {
      return { ok: true, versioning: null };
    }
  }
}
