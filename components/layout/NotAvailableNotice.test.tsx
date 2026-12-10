import { GlobalRegistrator } from '@happy-dom/global-registrator';
import { afterAll, afterEach, describe, expect, mock, test } from 'bun:test';

GlobalRegistrator.register();
afterAll(async () => { await GlobalRegistrator.unregister(); });

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const location = { pathname: '/projects/checkout' };
void mock.module('next/navigation', () => ({ usePathname: () => location.pathname }));

const { act, createElement } = await import('react');
const { createRoot } = await import('react-dom/client');
const { default: RootNotFound } = await import('../../app/not-found');
const { default: AppNotFound } = await import('../../app/(app)/not-found');

let mounted: Array<{ container: HTMLElement, root: { unmount: () => void } }> = [];

afterEach(() => {
  mounted.forEach(({ container, root }) => {
    act(() => { root.unmount(); });
    container.remove();
  });
  mounted = [];
  location.pathname = '/projects/checkout';
});

function render(component: () => unknown): HTMLElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => { root.render(createElement(component as never)); });
  mounted.push({ container, root });
  return container;
}

describe('Find a way back when an address leads nowhere (BK-3095)', () => {
  test('the full page offers one link, Go to Bunkai, to the start page', () => {
    const container = render(RootNotFound);
    expect(container.querySelector('h1')?.textContent).toBe('This page is not available');
    expect(container.textContent).toContain('It may have been moved or deleted, or you don’t have access to it.');
    const links = container.querySelectorAll('a');
    expect(links.length).toBe(1);
    expect(links[0]?.textContent).toBe('Go to Bunkai');
    expect(links[0]?.getAttribute('href')).toBe('/');
  });

  test('inside the app a Project address offers Back to projects', () => {
    const container = render(AppNotFound);
    const links = container.querySelectorAll('a');
    expect(links.length).toBe(1);
    expect(links[0]?.textContent).toBe('Back to projects');
    expect(links[0]?.getAttribute('href')).toBe('/projects');
  });

  test('inside the app a settings address offers Go to Home', () => {
    location.pathname = '/settings/jira';
    const container = render(AppNotFound);
    const links = container.querySelectorAll('a');
    expect(links.length).toBe(1);
    expect(links[0]?.textContent).toBe('Go to Home');
    expect(links[0]?.getAttribute('href')).toBe('/home');
  });

  test('never prints a Project name or the address that failed', () => {
    location.pathname = '/projects/secret-checkout';
    const container = render(AppNotFound);
    expect(container.textContent).not.toContain('secret-checkout');
    expect(container.textContent).not.toContain('checkout');
  });
});
