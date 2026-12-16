import { describe, expect, it } from 'bun:test';
import config from './next.config';

describe('old production host redirect', () => {
  it('redirects pages only for upexbunkai.vercel.app, temporarily', async () => {
    const rules = await config.redirects!();
    expect(rules.map(rule => rule.source)).toEqual(['/', '/:path((?!api/|_next/).+)']);
    for (const rule of rules) {
      expect(rule.has).toEqual([{ type: 'host', value: 'upexbunkai.vercel.app' }]);
      expect(rule.destination.startsWith('https://bunkai.upexgalaxy.com/')).toBe(true);
      expect('permanent' in rule && rule.permanent).toBe(false);
    }
  });
});
