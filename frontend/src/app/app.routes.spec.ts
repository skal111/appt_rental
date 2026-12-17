import { describe, expect, it } from 'vitest';
import { routes } from './app.routes';

describe('routes', () => {
  it('declares the showcase and apply pages only', () => {
    expect(routes.map((r) => r.path)).toEqual(['', 'apply']);
  });

  it('lazy-loads a component for every route', async () => {
    for (const route of routes) {
      expect(route.loadComponent, `route "${route.path}"`).toBeTypeOf('function');
      const component = await (route.loadComponent as () => Promise<unknown>)();
      expect(component, `route "${route.path}"`).toBeTruthy();
    }
  });
});
