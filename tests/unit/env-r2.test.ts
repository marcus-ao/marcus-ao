import assert from 'node:assert/strict';
import test from 'node:test';
import { DeleteObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { DEFAULT_ASSET_CDN_ORIGIN, DEFAULT_SITE_URL, getPublicEnv, getR2Credentials, registrableDomain } from '@/lib/config/env';
import { createR2Client, IMMUTABLE_CACHE_CONTROL } from '@/lib/media/r2-client';

test('getPublicEnv 在无环境变量时返回确定性默认值，并校验独立 eTLD+1 沙箱域隔离', () => {
  assert.deepEqual(getPublicEnv({}), {
    siteUrl: DEFAULT_SITE_URL,
    assetCdnOrigin: DEFAULT_ASSET_CDN_ORIGIN,
  });

  assert.deepEqual(
    getPublicEnv({
      NEXT_PUBLIC_SITE_URL: 'http://127.0.0.1:3000/',
      NEXT_PUBLIC_ASSET_CDN_ORIGIN: 'https://assets.example.org/',
      NEXT_PUBLIC_SANDBOX_ORIGIN: 'https://sandbox.isolated-example.net',
    }),
    {
      siteUrl: 'http://127.0.0.1:3000',
      assetCdnOrigin: 'https://assets.example.org',
      sandboxOrigin: 'https://sandbox.isolated-example.net',
    },
  );

  // 禁止同源、含路径/凭据、非 https CDN、或复用主站 eTLD+1 的沙箱域。
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_ASSET_CDN_ORIGIN: DEFAULT_SITE_URL }), /不得与/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_ASSET_CDN_ORIGIN: 'http://assets.marcusao.stream' }), /https/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_ASSET_CDN_ORIGIN: 'https://assets.marcusao.stream/sub' }), /Origin/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_ASSET_CDN_ORIGIN: 'https://u:p@assets.marcusao.stream' }), /凭据/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_SANDBOX_ORIGIN: 'https://marcusao.stream' }), /独立可注册根域/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_SANDBOX_ORIGIN: 'https://sandbox.marcusao.stream' }), /独立可注册根域/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_SANDBOX_ORIGIN: 'https://sandbox.marcusao.stream.' }), /尾点域名/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_SITE_URL: 'https://www.marcusao.stream.' }), /尾点域名/);
  assert.throws(() => getPublicEnv({ NEXT_PUBLIC_ASSET_CDN_ORIGIN: 'https://assets.marcusao.stream.' }), /尾点域名/);
  assert.throws(
    () => getPublicEnv({
      NEXT_PUBLIC_SITE_URL: 'https://www.marcusao.stream',
      NEXT_PUBLIC_ASSET_CDN_ORIGIN: 'https://assets.cdn-example.org',
      NEXT_PUBLIC_SANDBOX_ORIGIN: 'https://sandbox.cdn-example.org',
    }),
    /独立可注册根域/,
  );
  assert.throws(
    () => getPublicEnv({
      NEXT_PUBLIC_SITE_URL: 'https://blog.example.co.uk',
      NEXT_PUBLIC_ASSET_CDN_ORIGIN: 'https://assets.example.co.uk',
      NEXT_PUBLIC_SANDBOX_ORIGIN: 'https://sandbox.example.co.uk',
    }),
    /独立可注册根域/,
  );
  assert.equal(registrableDomain('a.b.example.co.uk'), 'example.co.uk');
  assert.equal(registrableDomain('www.marcusao.stream'), 'marcusao.stream');
});

test('getR2Credentials 惰性校验缺失变量且不泄露凭据值', () => {
  assert.throws(
    () => getR2Credentials({ R2_BUCKET: 'demo', R2_SECRET_ACCESS_KEY: 'top-secret-value' }),
    error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /R2_ENDPOINT_URL/);
      assert.match(error.message, /R2_ACCESS_KEY_ID/);
      assert.doesNotMatch(error.message, /top-secret-value/);
      return true;
    },
  );
  const creds = getR2Credentials({
    R2_ENDPOINT_URL: 'https://acc.r2.cloudflarestorage.com/',
    R2_BUCKET: 'blog-assets',
    R2_ACCESS_KEY_ID: 'key-id',
    R2_SECRET_ACCESS_KEY: 'secret-val',
  });
  assert.equal(creds.endpointUrl, 'https://acc.r2.cloudflarestorage.com');
  assert.equal(creds.bucket, 'blog-assets');
});

test('R2 客户端支持幂等跳过、不可变冲突阻断、删除与错误脱敏', async () => {
  const objects = new Map<string, { body: Uint8Array; contentType?: string; cacheControl?: string }>();
  const r2 = createR2Client({
    bucket: 'test-bucket',
    client: {
      async send(command: unknown) {
        if (command instanceof HeadObjectCommand) {
          const key = command.input.Key!;
          const item = objects.get(key);
          if (!item) {
            const err = Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } });
            throw err;
          }
          return {
            ContentLength: item.body.byteLength,
            ContentType: item.contentType,
            CacheControl: item.cacheControl,
          };
        }
        if (command instanceof PutObjectCommand) {
          const key = command.input.Key!;
          if (key === 'media/error.webp') {
            throw Object.assign(
              new Error('Authorization: AWS4-HMAC-SHA256 Secret=super-secret-leak'),
              { name: 'AccessDenied', $metadata: { httpStatusCode: 403 } },
            );
          }
          objects.set(key, {
            body: command.input.Body as Uint8Array,
            contentType: command.input.ContentType,
            cacheControl: command.input.CacheControl,
          });
          return {};
        }
        if (command instanceof DeleteObjectCommand) {
          objects.delete(command.input.Key!);
          return {};
        }
        throw new Error('Unexpected command');
      },
    },
  });

  const sha = 'a'.repeat(64);
  const body = new Uint8Array([1, 2, 3, 4]);
  assert.deepEqual(await r2.headObject('media/demo.webp'), { exists: false });

  // 首次上传强制写入 immutable Cache-Control。
  assert.deepEqual(await r2.uploadImmutable({ key: 'media/demo.webp', body, contentType: 'image/webp', sha256: sha }), {
    uploaded: true,
  });
  const head = await r2.headObject('media/demo.webp');
  assert.equal(head.exists, true);
  assert.equal(head.bytes, 4);
  assert.equal(head.cacheControl, IMMUTABLE_CACHE_CONTROL);

  // 同字节幂等跳过。
  assert.deepEqual(await r2.uploadImmutable({ key: 'media/demo.webp', body, contentType: 'image/webp', sha256: sha }), {
    uploaded: false,
  });

  // 不可变路径长度冲突必须抛错。
  await assert.rejects(
    () => r2.uploadImmutable({ key: 'media/demo.webp', body: new Uint8Array([1, 2]), contentType: 'image/webp', sha256: sha }),
    /冲突/,
  );

  // 错误脱敏：仅保留状态码、错误码与逻辑 Key，严禁泄露签名或密钥。
  await assert.rejects(
    () => r2.uploadImmutable({ key: 'media/error.webp', body, contentType: 'image/webp', sha256: sha }),
    error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /HTTP 403/);
      assert.match(error.message, /AccessDenied/);
      assert.match(error.message, /media\/error\.webp/);
      assert.doesNotMatch(error.message, /super-secret-leak|AWS4-HMAC-SHA256/);
      return true;
    },
  );

  await r2.deleteObject('media/demo.webp');
  assert.deepEqual(await r2.headObject('media/demo.webp'), { exists: false });
});
