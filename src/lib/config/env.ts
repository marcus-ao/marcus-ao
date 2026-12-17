export type PublicEnv = {
  siteUrl: string;
  assetCdnOrigin: string;
  sandboxOrigin?: string;
};

export type R2Credentials = {
  endpointUrl: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
};

export const DEFAULT_SITE_URL = 'https://www.marcusao.stream';
export const DEFAULT_ASSET_CDN_ORIGIN = 'https://assets.marcusao.stream';

// 常见双段公共后缀，避免将 *.co.uk / *.com.cn 误判为同一 eTLD+1。
const MULTI_PART_PUBLIC_SUFFIXES = new Set([
  'ac.uk', 'co.jp', 'co.kr', 'co.nz', 'co.uk', 'com.au', 'com.br', 'com.cn',
  'com.hk', 'com.sg', 'com.tw', 'edu.cn', 'gov.cn', 'gov.uk', 'net.cn',
  'org.au', 'org.cn', 'org.hk', 'org.uk',
]);

function parseOrigin(raw: string, name: string, allowLocalHttp: boolean): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} 不是合法 URL`);
  }
  const isLocalHttp = allowLocalHttp && parsed.protocol === 'http:' && parsed.hostname === '127.0.0.1';
  if (parsed.protocol !== 'https:' && !isLocalHttp) {
    throw new Error(`${name} 必须使用 https 协议`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${name} 不允许包含凭据`);
  }
  if (parsed.hostname.endsWith('.')) {
    throw new Error(`${name} 不允许包含尾点域名`);
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error(`${name} 只能包含 Origin，不能包含路径、查询或片段`);
  }
  return parsed;
}

/** 提取主机的可注册根域（eTLD+1），用于校验沙箱域与主站彻底隔离。 */
export function registrableDomain(hostname: string): string {
  const normalized = hostname.toLowerCase().replace(/\.$/, '');
  const labels = normalized.split('.').filter(Boolean);
  if (labels.length <= 2) return normalized;
  const lastTwo = labels.slice(-2).join('.');
  if (MULTI_PART_PUBLIC_SUFFIXES.has(lastTwo) && labels.length >= 3) {
    return labels.slice(-3).join('.');
  }
  return lastTwo;
}

/** 读取并校验公开站点与 CDN Origin，在无 .env 的 CI 下提供确定性默认值。 */
export function getPublicEnv(env?: Record<string, string | undefined>): PublicEnv {
  const rawSite = (env ? env.NEXT_PUBLIC_SITE_URL : process.env.NEXT_PUBLIC_SITE_URL)?.trim() || DEFAULT_SITE_URL;
  const rawAsset = (env ? env.NEXT_PUBLIC_ASSET_CDN_ORIGIN : process.env.NEXT_PUBLIC_ASSET_CDN_ORIGIN)?.trim() || DEFAULT_ASSET_CDN_ORIGIN;
  const rawSandbox = (env ? env.NEXT_PUBLIC_SANDBOX_ORIGIN : process.env.NEXT_PUBLIC_SANDBOX_ORIGIN)?.trim();

  const site = parseOrigin(rawSite, 'NEXT_PUBLIC_SITE_URL', true);
  const asset = parseOrigin(rawAsset, 'NEXT_PUBLIC_ASSET_CDN_ORIGIN', false);

  if (asset.origin === site.origin) {
    throw new Error('NEXT_PUBLIC_ASSET_CDN_ORIGIN 不得与 NEXT_PUBLIC_SITE_URL 同源');
  }

  if (!rawSandbox) {
    return { siteUrl: site.origin, assetCdnOrigin: asset.origin };
  }

  const sandbox = parseOrigin(rawSandbox, 'NEXT_PUBLIC_SANDBOX_ORIGIN', false);
  if (sandbox.origin === site.origin || sandbox.origin === asset.origin) {
    throw new Error('NEXT_PUBLIC_SANDBOX_ORIGIN 不得与主站或静态资源域同源');
  }
  const siteRoot = registrableDomain(site.hostname);
  const assetRoot = registrableDomain(asset.hostname);
  const sandboxRoot = registrableDomain(sandbox.hostname);
  if (sandboxRoot === siteRoot || sandboxRoot === assetRoot) {
    throw new Error(`NEXT_PUBLIC_SANDBOX_ORIGIN 必须使用独立可注册根域，禁止复用 ${sandboxRoot}`);
  }

  return {
    siteUrl: site.origin,
    assetCdnOrigin: asset.origin,
    sandboxOrigin: sandbox.origin,
  };
}

/** 惰性读取并校验 Cloudflare R2 私有写凭据，仅在离线 CLI 上传或运维时调用。 */
export function getR2Credentials(env: Record<string, string | undefined> = process.env): R2Credentials {
  const endpointRaw = env.R2_ENDPOINT_URL?.trim();
  const bucket = env.R2_BUCKET?.trim();
  const accessKeyId = env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = env.R2_SECRET_ACCESS_KEY?.trim();

  const missing: string[] = [];
  if (!endpointRaw) missing.push('R2_ENDPOINT_URL');
  if (!bucket) missing.push('R2_BUCKET');
  if (!accessKeyId) missing.push('R2_ACCESS_KEY_ID');
  if (!secretAccessKey) missing.push('R2_SECRET_ACCESS_KEY');
  if (missing.length) {
    throw new Error(`缺少 R2 环境变量：${missing.join(', ')}。请在本地 .env.local 中配置后重试`);
  }

  const endpoint = parseOrigin(endpointRaw!, 'R2_ENDPOINT_URL', true);
  return {
    endpointUrl: endpoint.origin,
    bucket: bucket!,
    accessKeyId: accessKeyId!,
    secretAccessKey: secretAccessKey!,
  };
}
