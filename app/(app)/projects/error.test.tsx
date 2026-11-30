import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const calls: string[] = [];
const router = { push: () => {}, refresh: () => { calls.push('refresh'); } };
const location = { pathname: '/projects/checkout/runs' };
void mock.module('next/navigation', () => ({ useRouter: () => router, usePathname: () => location.pathname }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: ProjectError } = await import('./error');

let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

afterEach(() => {
  mounted.forEach(({ container, root }) => {
    act(() => { root.unmount(); });
    container.remove();
  });
  mounted = [];
  calls.length = 0;
  location.pathname = '/projects/checkout/runs';
});

function render(): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const error = Object.assign(new Error('An error occurred in the Server Components render.'), { digest: '42' });
  act(() => { root.render(createElement(ProjectError, { error, reset: () => { calls.push('reset'); } })); });
  mounted.push({ container, root });
  return container;
}

describe('Project could not load (BK-2790)', () => {
  test('announces that the project could not load, without the raw server message', () => {
    const container = render();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('This project could not load');
    expect(container.textContent).not.toContain('Server Components');
  });

  test('Retry refreshes the server render before resetting the boundary', async () => {
    const container = render();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="project-load-retry"]')?.click();
    });
    expect(calls).toEqual(['refresh', 'reset']);
  });

  test('offers a way back to the projects list', () => {
    const container = render();
    expect(container.querySelector('[data-testid="project-load-back"]')?.getAttribute('href')).toBe('/projects');
  });

  for (const pathname of ['/projects', '/projects/new']) {
    test(`on ${pathname} it names the projects list and offers no way back to it`, () => {
      location.pathname = pathname;
      const container = render();
      expect(container.querySelector('[role="alert"]')?.textContent).toContain('Projects could not load');
      expect(container.querySelector('[data-testid="project-load-back"]')).toBeNull();
    });
  }
});
