import {
  DeleteObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  type HeadObjectCommandOutput,
} from '@aws-sdk/client-s3';
import { getR2Credentials, type R2Credentials } from '@/lib/config/env';

export const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

export type HeadObjectResult = {
  exists: boolean;
  bytes?: number;
  contentType?: string;
  cacheControl?: string;
};

export type UploadImmutableParams = {
  key: string;
  body: Uint8Array;
  contentType: string;
  sha256: string;
};

export type S3CommandSender = {
  send(command: unknown): Promise<unknown>;
};

export type R2Client = {
  headObject(key: string): Promise<HeadObjectResult>;
  uploadImmutable(params: UploadImmutableParams): Promise<{ uploaded: boolean }>;
  deleteObject(key: string): Promise<void>;
};

type AwsLikeError = {
  name?: string;
  Code?: string;
  code?: string;
  $metadata?: { httpStatusCode?: number };
};

function sanitizeR2Error(action: string, key: string, error: unknown): Error {
  const err = (error && typeof error === 'object' ? error : {}) as AwsLikeError;
  const status = err.$metadata?.httpStatusCode;
  const code = err.Code ?? err.code ?? err.name ?? 'UnknownError';
  const detail = [status ? `HTTP ${status}` : null, code].filter(Boolean).join(' ');
  return new Error(`R2 ${action} 失败 [${key}] (${detail})`);
}

function isNotFoundError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const err = error as AwsLikeError;
  if (err.$metadata?.httpStatusCode === 404) return true;
  const code = err.Code ?? err.code ?? err.name;
  return code === 'NotFound' || code === 'NoSuchKey';
}

function assertValidKey(key: string) {
  if (!key || key.startsWith('/') || key.includes('..') || /\p{Cc}/u.test(key)) {
    throw new Error(`非法的 R2 对象路径：${key}`);
  }
}

/** 创建基于标准 S3 协议的 R2 客户端，支持在测试中注入 Mock Client。 */
export function createR2Client(options?: {
  credentials?: R2Credentials;
  client?: S3CommandSender;
  bucket?: string;
}): R2Client {
  let bucket = options?.bucket;
  let sender = options?.client;
  if (!sender || !bucket) {
    const creds = options?.credentials ?? getR2Credentials();
    bucket ??= creds.bucket;
    sender ??= new S3Client({
      region: 'auto',
      endpoint: creds.endpointUrl,
      credentials: {
        accessKeyId: creds.accessKeyId,
        secretAccessKey: creds.secretAccessKey,
      },
    });
  }
  const activeBucket = bucket;
  const activeSender = sender;

  async function headObject(key: string): Promise<HeadObjectResult> {
    assertValidKey(key);
    try {
      const response = (await activeSender.send(
        new HeadObjectCommand({ Bucket: activeBucket, Key: key }),
      )) as HeadObjectCommandOutput;
      return {
        exists: true,
        bytes: response.ContentLength,
        contentType: response.ContentType,
        cacheControl: response.CacheControl,
      };
    } catch (error) {
      if (isNotFoundError(error)) return { exists: false };
      throw sanitizeR2Error('HeadObject', key, error);
    }
  }

  async function uploadImmutable(params: UploadImmutableParams): Promise<{ uploaded: boolean }> {
    const { key, body, contentType, sha256 } = params;
    assertValidKey(key);
    if (!/^[a-f0-9]{64}$/.test(sha256)) {
      throw new Error(`R2 上传摘要格式无效 [${key}]`);
    }
    const existing = await headObject(key);
    if (existing.exists) {
      if (existing.bytes === body.byteLength) {
        return { uploaded: false };
      }
      throw new Error(
        `R2 不可变路径冲突 [${key}]：线上字节数(${existing.bytes ?? '未知'})与待上传(${body.byteLength})不符`,
      );
    }
    try {
      await activeSender.send(
        new PutObjectCommand({
          Bucket: activeBucket,
          Key: key,
          Body: body,
          ContentType: contentType,
          CacheControl: IMMUTABLE_CACHE_CONTROL,
          Metadata: { sha256 },
        }),
      );
      return { uploaded: true };
    } catch (error) {
      throw sanitizeR2Error('PutObject', key, error);
    }
  }

  async function deleteObject(key: string): Promise<void> {
    assertValidKey(key);
    try {
      await activeSender.send(
        new DeleteObjectCommand({ Bucket: activeBucket, Key: key }),
      );
    } catch (error) {
      throw sanitizeR2Error('DeleteObject', key, error);
    }
  }

  return { headObject, uploadImmutable, deleteObject };
}
