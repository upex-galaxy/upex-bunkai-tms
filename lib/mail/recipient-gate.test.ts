import { describe, expect, test } from 'bun:test';
import { isRecipientAllowed } from './recipient-gate';

const staging = { VERCEL_ENV: 'preview', RESEND_RECIPIENT_ALLOWLIST: ' Owner@example.com , @qa.example.test ' };

describe('isRecipientAllowed — preview deployments, staging included', () => {
  test('allows an exact address, ignoring case', () => {
    expect(isRecipientAllowed('owner@EXAMPLE.com', staging)).toBe(true);
  });

  test('allows any mailbox of a listed domain', () => {
    expect(isRecipientAllowed('tc17-member@qa.example.test', staging)).toBe(true);
  });

  test('blocks an address that is not listed', () => {
    expect(isRecipientAllowed('someone@example.com', staging)).toBe(false);
  });

  test('blocks a lookalike domain', () => {
    expect(isRecipientAllowed('a@sub.qa.example.test', staging)).toBe(false);
    expect(isRecipientAllowed('a@qa.example.test.evil.test', staging)).toBe(false);
  });

  test('blocks a value that carries more than one address', () => {
    expect(isRecipientAllowed('someone@example.com,owner@example.com', staging)).toBe(false);
    expect(isRecipientAllowed('x <someone@qa.example.test>', staging)).toBe(false);
  });

  test('blocks everyone when the list is unset or empty', () => {
    expect(isRecipientAllowed('owner@example.com', { VERCEL_ENV: 'preview' })).toBe(false);
    expect(isRecipientAllowed('owner@example.com', { VERCEL_ENV: 'preview', RESEND_RECIPIENT_ALLOWLIST: ' , ' })).toBe(false);
  });
});

describe('isRecipientAllowed — production and local', () => {
  test('never filters outside preview deployments', () => {
    expect(isRecipientAllowed('someone@example.com', { VERCEL_ENV: 'production' })).toBe(true);
    expect(isRecipientAllowed('someone@example.com', {})).toBe(true);
  });
});
