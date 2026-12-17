import test from 'node:test';
import assert from 'node:assert/strict';
import { publicPageView } from '@/lib/config/analytics';
import { siteUrl } from '@/lib/config/site';

test('统计只保留同源公开页面路径，不携带查询、片段、身份或其他数据', () => {
  const paths = ['/', '/blog', '/tags/' + encodeURIComponent('笔记')];
  for (const url of paths) {
    const event = { type: 'pageview' as const, url: url + '?term=FICTIONAL#fragment', extra: 'FICTIONAL' };
    assert.deepEqual(publicPageView(event, siteUrl, paths), { type: 'pageview', url: siteUrl + url });
  }
  const user = new URL(siteUrl);
  user.username = 'fixture';
  const foreign = new URL(siteUrl);
  foreign.hostname = 'example.invalid';
  for (const url of [user.href, foreign.href, '/draft', '/search-index.json', '/pagefind/pagefind.js', '/content/demo.csv', '/tags/%ZZ', 'http://[']) {
    assert.equal(publicPageView({ type: 'pageview', url }, siteUrl, paths), null);
  }
  const lowercaseTag = '/tags/' + encodeURIComponent('笔记').toLowerCase();
  assert.deepEqual(
    publicPageView({ type: 'pageview', url: lowercaseTag + '?ref=test' }, siteUrl, paths),
    { type: 'pageview', url: siteUrl + '/tags/' + encodeURIComponent('笔记') },
  );
  assert.equal(publicPageView({ type: 'event', url: siteUrl }, siteUrl, paths), null);
});
