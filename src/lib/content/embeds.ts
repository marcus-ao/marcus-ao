import path from 'node:path';
import type { Element, ElementContent } from 'hast';
import { h } from 'hastscript';
import { getPublicEnv, registrableDomain } from '@/lib/config/env';
import type { Locale } from './model';

export type ResolvedMedia = {
  logicalKey: string;
  href: string;
  mime: string;
  kind: 'image' | 'animated-image' | 'video' | 'pdf' | 'html-sandbox' | 'download';
  origin: 'local' | 'asset' | 'sandbox';
  bytes?: number;
  width?: number;
  height?: number;
};

export type EmbedContext = {
  file: string;
  line: number;
  locale: Locale;
  alt: string;
  caption?: string;
  isLeadCover: boolean;
};

export interface EmbedAdapter {
  readonly kinds: readonly ResolvedMedia['kind'][];
  render(media: ResolvedMedia, ctx: EmbedContext): Element;
}

function formatFileBytes(bytes: number | undefined): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function mediaFileName(media: ResolvedMedia): string {
  const fromKey = media.logicalKey ? path.posix.basename(media.logicalKey) : '';
  if (fromKey) return fromKey;
  const cleanHref = media.href.split(/[?#]/, 1)[0] ?? '';
  try {
    return decodeURIComponent(path.posix.basename(cleanHref)) || 'document';
  } catch {
    return path.posix.basename(cleanHref) || 'document';
  }
}

export const imageEmbedAdapter: EmbedAdapter = {
  kinds: ['image', 'animated-image'],
  render(media, ctx) {
    if (!media.width || !media.height) {
      throw new Error(`${ctx.file}:${ctx.line} [image] 缺少实际尺寸`);
    }
    return h('img', {
      src: media.href,
      alt: ctx.alt,
      width: media.width,
      height: media.height,
      decoding: 'async',
      ...(media.origin === 'asset' ? { crossOrigin: 'anonymous' } : {}),
      ...(ctx.isLeadCover ? { loading: 'eager', fetchPriority: 'high' } : { loading: 'lazy' }),
    });
  },
};

export const videoEmbedAdapter: EmbedAdapter = {
  kinds: ['video'],
  render(media, ctx) {
    if (media.origin !== 'asset') {
      throw new Error(`${ctx.file}:${ctx.line} [embed] 视频嵌入必须托管于 R2 静态资源域`);
    }
    const zh = ctx.locale === 'zh-CN';
    const fileName = mediaFileName(media);
    const children: ElementContent[] = [
      h(
        'video',
        {
          controls: true,
          preload: 'metadata',
          playsInline: true,
          src: media.href,
          ariaLabel: ctx.alt || fileName,
        },
        [
          h('p', { 'data-embed-chrome': '' }, [
            h(
              'a',
              {
                href: media.href,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
              zh ? `下载视频：${fileName}` : `Download video: ${fileName}`,
            ),
          ]),
        ],
      ),
    ];
    if (ctx.caption) {
      children.push(h('figcaption.markdown-figure-caption', ctx.caption));
    }
    return h(
      'figure.markdown-figure.markdown-embed-video',
      { 'data-embed-kind': 'video', 'data-embed-chrome': '' },
      children,
    );
  },
};

export const pdfEmbedAdapter: EmbedAdapter = {
  kinds: ['pdf'],
  render(media, ctx) {
    const zh = ctx.locale === 'zh-CN';
    const fileName = mediaFileName(media);
    const sizeLabel = formatFileBytes(media.bytes);
    const actions: ElementContent[] = [];

    if (media.origin === 'local') {
      // 本地 PDF 经 /content/[...file] 强制下发 Content-Disposition: attachment，仅提供下载按钮。
      actions.push(
        h(
          'a.markdown-embed-action',
          { href: media.href, download: '' },
          zh ? '下载 PDF' : 'Download PDF',
        ),
      );
    } else if (media.origin === 'asset') {
      actions.push(
        h(
          'a.markdown-embed-action',
          { href: media.href, target: '_blank', rel: 'noopener noreferrer' },
          zh ? '打开阅读' : 'Open PDF',
        ),
        h(
          'a.markdown-embed-action',
          { href: media.href, download: fileName, target: '_blank', rel: 'noopener noreferrer' },
          zh ? '下载 PDF' : 'Download PDF',
        ),
      );
    } else {
      throw new Error(`${ctx.file}:${ctx.line} [embed] PDF 嵌入不支持 origin=${media.origin}`);
    }

    const metaParts = ['PDF', sizeLabel].filter(Boolean).join(' · ');
    const card = h('div.markdown-embed-card', { 'data-embed-chrome': '' }, [
      h('div.markdown-embed-meta', [
        h('span.markdown-embed-name', fileName),
        h('span.markdown-embed-size', metaParts),
      ]),
      h('div.markdown-embed-actions', actions),
    ]);

    const children: ElementContent[] = [card];
    if (ctx.caption) {
      children.push(h('figcaption.markdown-figure-caption', ctx.caption));
    }
    return h(
      'figure.markdown-figure.markdown-embed-pdf',
      { 'data-embed-kind': 'pdf', 'data-embed-chrome': '' },
      children,
    );
  },
};

/** 独立 eTLD+1 沙箱域硬校验，彻底阻断同根域子域名引起的 Cookie 污染与主站逃逸。 */
export function assertIsolatedSandboxUrl(mediaHref: string, ctx: Pick<EmbedContext, 'file' | 'line'>) {
  const { siteUrl, assetCdnOrigin, sandboxOrigin } = getPublicEnv();
  if (!sandboxOrigin) {
    throw new Error(`${ctx.file}:${ctx.line} [embed] 嵌入沙箱 HTML 必须配置独立域名 NEXT_PUBLIC_SANDBOX_ORIGIN`);
  }
  const site = new URL(siteUrl);
  const asset = new URL(assetCdnOrigin);
  const sandbox = new URL(sandboxOrigin);
  if (sandbox.origin === site.origin || sandbox.origin === asset.origin) {
    throw new Error(`${ctx.file}:${ctx.line} [embed] NEXT_PUBLIC_SANDBOX_ORIGIN 不得与主站或静态资源域同源`);
  }
  const siteRoot = registrableDomain(site.hostname);
  const assetRoot = registrableDomain(asset.hostname);
  const sandboxHost = sandbox.hostname.toLowerCase();
  if (
    sandboxHost === siteRoot
    || sandboxHost.endsWith('.' + siteRoot)
    || sandboxHost === assetRoot
    || sandboxHost.endsWith('.' + assetRoot)
  ) {
    throw new Error(`${ctx.file}:${ctx.line} [embed] NEXT_PUBLIC_SANDBOX_ORIGIN 必须使用独立可注册根域`);
  }
  const parsedHref = new URL(mediaHref);
  if (parsedHref.origin !== sandbox.origin) {
    throw new Error(`${ctx.file}:${ctx.line} [embed] 沙箱 HTML 地址与 NEXT_PUBLIC_SANDBOX_ORIGIN 不一致`);
  }
}

export const htmlSandboxEmbedAdapter: EmbedAdapter = {
  kinds: ['html-sandbox'],
  render(media, ctx) {
    if (media.origin !== 'sandbox') {
      throw new Error(`${ctx.file}:${ctx.line} [embed] HTML 沙箱嵌入的 origin 必须为 sandbox`);
    }
    assertIsolatedSandboxUrl(media.href, ctx);
    const fileName = mediaFileName(media);
    const children: ElementContent[] = [
      h('iframe', {
        src: media.href,
        title: ctx.alt || fileName,
        sandbox: 'allow-scripts',
        allow: '',
        referrerPolicy: 'no-referrer',
        loading: 'lazy',
      }),
    ];
    if (ctx.caption) {
      children.push(h('figcaption.markdown-figure-caption', ctx.caption));
    }
    return h(
      'figure.markdown-figure.markdown-embed-sandbox',
      { 'data-embed-kind': 'html-sandbox', 'data-embed-chrome': '' },
      children,
    );
  },
};

export class EmbedRegistry {
  private readonly adapters = new Map<ResolvedMedia['kind'], EmbedAdapter>();

  constructor(initial: readonly EmbedAdapter[] = []) {
    for (const adapter of initial) this.register(adapter);
  }

  register(adapter: EmbedAdapter) {
    for (const kind of adapter.kinds) {
      this.adapters.set(kind, adapter);
    }
  }

  has(kind: ResolvedMedia['kind']): boolean {
    return this.adapters.has(kind);
  }

  render(media: ResolvedMedia, ctx: EmbedContext): Element {
    const adapter = this.adapters.get(media.kind);
    if (!adapter) {
      throw new Error(`${ctx.file}:${ctx.line} [embed] 未注册的嵌入类型：${media.kind}`);
    }
    return adapter.render(media, ctx);
  }
}

export const defaultEmbedRegistry = new EmbedRegistry([
  imageEmbedAdapter,
  videoEmbedAdapter,
  pdfEmbedAdapter,
  htmlSandboxEmbedAdapter,
]);
