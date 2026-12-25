import type { SelectProps } from './select';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, mock } from 'bun:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Input } from './input';
import { Select } from './select';
import { Textarea } from './textarea';

const router = { push: () => {} };
void mock.module('next/navigation', () => ({ useRouter: () => router }));
const { MindMapView } = await import('../../app/(app)/projects/[projectSlug]/mind-map-view');

const ROOT = join(import.meta.dir, '..', '..');
const MOCKUP_CSS = readFileSync(join(ROOT, '.context/designs/bunkai-test-management-tool/project/styles.css'), 'utf8');
const APP_CSS = readFileSync(join(ROOT, 'app/globals.css'), 'utf8');

const PORTED_SELECTORS = [
  '.divider',
  '.v-divider',
  '.seg',
  '.seg > button',
  '.seg > button:hover',
  '.seg > button[aria-pressed="true"]',
  '.tag',
  '.tag .x',
  '.tag .x:hover',
  '.t-pass',
  '.t-fail',
  '.t-blocked',
  '.t-skipped',
  '.t-running',
  '.t-accent',
  '.caret',
  '.bar',
  '.bar > .fill',
  '.bar > .fill[data-color="pass"]',
  '.bar > .fill[data-color="running"]',
  '.bar.seg-bar',
  '.bar.seg-bar > span',
];

function normalizeSelector(selector: string): string {
  return selector.trim().replace(/\s+/g, ' ').replace(/'/g, '"');
}

function rulesOf(css: string): Map<string, Map<string, string>> {
  const rules = new Map<string, Map<string, string>>();
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const [, selectorList, body] of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const declarations = new Map<string, string>();
    for (const declaration of body.split(';')) {
      const colon = declaration.indexOf(':');
      if (colon === -1) {
        continue;
      }
      const property = declaration.slice(0, colon).trim();
      const value = declaration.slice(colon + 1).replace(/\s+/g, '').replace(/'/g, '"');
      declarations.set(property, value);
    }
    for (const selector of selectorList.split(',')) {
      rules.set(normalizeSelector(selector), declarations);
    }
  }
  return rules;
}

describe('mockup atoms ported to app/globals.css', () => {
  const mockup = rulesOf(MOCKUP_CSS);
  const app = rulesOf(APP_CSS);

  for (const selector of PORTED_SELECTORS) {
    it(`declares ${selector} exactly as the mockup does`, () => {
      const canonical = mockup.get(selector);
      expect(canonical).toBeDefined();
      expect(app.get(selector)).toEqual(canonical);
    });
  }

  it('defines the caret blink keyframes the .caret rule animates', () => {
    expect(APP_CSS).toMatch(/@keyframes caret\s*\{\s*50%\s*\{\s*opacity:\s*0;?\s*\}\s*\}/);
  });
});

describe('input atom', () => {
  const classesOf = (className?: string) => {
    const html = renderToStaticMarkup(createElement(Input, { className }));
    return /class="([^"]*)"/.exec(html)?.[1].split(/\s+/) ?? [];
  };
  const classes = classesOf();

  it('takes the mockup .input tokens at the ratified 26px height', () => {
    expect(classes).toEqual(expect.arrayContaining([
      'h-8',
      'text-[12.5px]',
      'leading-[1.4]',
      'px-[9px]',
      'bg-surface-2',
      'border',
      'border-stroke-2',
      'rounded-2',
      'text-fg-0',
      'placeholder:text-fg-4',
    ]));
  });

  it('shares its type, color and surface tokens with the textarea atom', () => {
    const html = renderToStaticMarkup(createElement(Textarea));
    const textarea = /class="([^"]*)"/.exec(html)?.[1].split(/\s+/) ?? [];
    const shared = ['text-[12.5px]', 'leading-[1.4]', 'px-[9px]', 'text-fg-0', 'bg-surface-2', 'border-stroke-2', 'rounded-2'];
    expect(classes).toEqual(expect.arrayContaining(shared));
    expect(textarea).toEqual(expect.arrayContaining(shared));
  });

  it('keeps the custom tokens and swaps only the overridden classes', () => {
    const merged = classesOf('text-fg-3 disabled:opacity-100');
    const kept = classes.filter(name => !['text-fg-0', 'disabled:opacity-50'].includes(name));
    expect(merged).toEqual([...kept, 'text-fg-3', 'disabled:opacity-100']);
  });

  it('lets an error border replace the resting and hover borders', () => {
    const merged = classesOf('border-signal-fail hover:border-signal-fail');
    const kept = classes.filter(name => !['border-stroke-2', 'hover:border-stroke-3'].includes(name));
    expect(merged).toEqual([...kept, 'border-signal-fail', 'hover:border-signal-fail']);
  });
});

describe('select atom', () => {
  const classesOf = (props: SelectProps = {}) => {
    const html = renderToStaticMarkup(createElement(Select, props));
    return /class="([^"]*)"/.exec(html)?.[1].split(/\s+/) ?? [];
  };

  it('shares its type, color and surface tokens with the input atom', () => {
    const html = renderToStaticMarkup(createElement(Input));
    const input = /class="([^"]*)"/.exec(html)?.[1].split(/\s+/) ?? [];
    const shared = ['text-[12.5px]', 'leading-[1.4]', 'text-fg-0', 'bg-surface-2', 'border-stroke-2', 'rounded-2'];
    expect(input).toEqual(expect.arrayContaining(shared));
    expect(classesOf()).toEqual(expect.arrayContaining([...shared, 'h-[26px]', 'pl-[9px]', 'pr-[26px]', 'select-chevron']));
  });

  it('keeps the small size at 24px and 11px text, in the same color', () => {
    const small = classesOf({ size: 'sm' });
    expect(small).toEqual(expect.arrayContaining(['h-[24px]', 'pl-[8px]', 'pr-[24px]', 'text-xs', 'text-fg-0']));
    expect(small).not.toContain('text-[12.5px]');
  });

  it('keeps every token next to a caller layout class', () => {
    expect(classesOf({ className: 'flex w-[172px]' })).toEqual([...classesOf(), 'flex', 'w-[172px]']);
  });
});

describe('textarea atom', () => {
  const html = renderToStaticMarkup(createElement(Textarea, { placeholder: 'Notes' }));
  const classes = /class="([^"]*)"/.exec(html)?.[1].split(/\s+/) ?? [];

  it('takes the mockup .textarea tokens: 12.5px, 7px 9px padding, bg-2, stroke-2, r-2', () => {
    expect(classes).toEqual(expect.arrayContaining([
      'text-[12.5px]',
      'leading-[1.4]',
      'px-[9px]',
      'py-[7px]',
      'bg-surface-2',
      'border',
      'border-stroke-2',
      'rounded-2',
      'text-fg-0',
      'placeholder:text-fg-4',
    ]));
  });

  it('resizes vertically from a 60px minimum height', () => {
    expect(classes).toEqual(expect.arrayContaining(['resize-y', 'min-h-[60px]']));
  });

  it('follows the mockup hover and focus states', () => {
    expect(classes).toEqual(expect.arrayContaining([
      'hover:border-stroke-3',
      'focus:border-accent',
      'focus:bg-surface-3',
      'outline-none',
    ]));
  });

  it('lets a caller extend the classes', () => {
    const extended = renderToStaticMarkup(createElement(Textarea, { className: 'font-mono' }));
    expect(extended).toContain('font-mono');
  });

  it('keeps the custom tokens and swaps only the overridden classes', () => {
    const extended = renderToStaticMarkup(createElement(Textarea, { className: 'resize-none font-mono' }));
    const merged = /class="([^"]*)"/.exec(extended)?.[1].split(/\s+/) ?? [];
    const kept = classes.filter(name => !['resize-y', 'font-sans'].includes(name));
    expect(merged).toEqual([...kept, 'resize-none', 'font-mono']);
  });
});

describe('textarea adoption', () => {
  const RAW_TEXTAREA_OWNERS = [
    'components/chat/MentionTextarea.tsx',
    'components/markdown/markdown-editor.tsx',
    'components/ui/textarea.tsx',
  ];

  it('leaves a raw <textarea> only in the atom and the two composite editors', () => {
    const owners = ['app', 'components'].flatMap(dir =>
      readdirSync(join(ROOT, dir), { recursive: true, encoding: 'utf8' })
        .filter(file => file.endsWith('.tsx') && !file.endsWith('.test.tsx'))
        .map(file => `${dir}/${file}`)
        .filter(file => /<textarea\b/.test(readFileSync(join(ROOT, file), 'utf8'))),
    );
    expect(owners.sort()).toEqual(RAW_TEXTAREA_OWNERS);
  });
});

describe('input adoption', () => {
  const ADOPTERS = [
    'components/bugs/BugCorrectionDialog.tsx',
    'components/bugs/BugFormDialog.tsx',
    'components/runs/RunnerView.tsx',
  ];

  for (const file of ADOPTERS) {
    it(`renders the text fields of ${file} through Input`, () => {
      const source = readFileSync(join(ROOT, file), 'utf8');
      expect(source).toMatch(/<Input\b/);
      expect(source).not.toMatch(/<input\b/);
    });
  }

  it('renders the bug evidence link through Input and leaves only the hidden file picker raw', () => {
    const source = readFileSync(join(ROOT, 'components/bugs/BugEvidenceField.tsx'), 'utf8');
    expect(source).toMatch(/<Input\s+type="text"\s+data-testid="bug-evidence-draft-input"/);
    expect(source.match(/<input\b/g)).toHaveLength(1);
    expect(source).toMatch(/<input\s[^>]*type="file"/);
  });
});

describe('.seg adoption', () => {
  const html = renderToStaticMarkup(createElement(MindMapView, { tree: [], projectSlug: 'web' }));
  const group = /<div data-testid="mind-map-modes" class="([^"]*)">([\s\S]*?)<\/div>/.exec(html);
  const buttons = [...(group?.[2] ?? '').matchAll(/<button([^>]*)>([^<]*)/g)].map(([, attrs, label]) => ({ attrs, label }));

  it('renders the mind map mode switcher through the .seg class alone', () => {
    expect(group?.[1]).toBe('seg');
  });

  it('keeps Topology pressed and the two data-gated modes disabled', () => {
    expect(buttons.map(b => b.label)).toEqual(['Topology', 'Coverage', 'Bug density']);
    expect(buttons[0].attrs).toContain('aria-pressed="true"');
    expect(buttons[0].attrs).not.toContain('disabled');
    for (const button of buttons.slice(1)) {
      expect(button.attrs).toContain('aria-pressed="false"');
      expect(button.attrs).toContain('disabled');
      expect(button.attrs).toContain('disabled:cursor-not-allowed');
    }
  });
});
