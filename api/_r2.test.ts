import { describe, expect, it } from 'vitest';
import {
  awsEncode,
  capRangeHeader,
  clearLoginFailures,
  isAuthed,
  loginRateLimited,
  makeAuthCookie,
  passwordMatches,
  presignGetUrl,
  PROXY_MAX_RANGE_BYTES,
  recordLoginFailure,
} from './_r2.js';

describe('SigV4 presign (AWS documented example)', () => {
  it('matches the AWS S3 presigned-URL example signature', () => {
    // AWS docs: "Authenticating Requests: Using Query Parameters" —
    // examplebucket/test.txt, AKIDEXAMPLE, 20130524T000000Z, expires 86400.
    const url = presignGetUrl({
      accessKeyId: 'AKIDEXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      host: 'examplebucket.s3.amazonaws.com',
      path: '/test.txt',
      expiresSec: 86400,
      now: new Date('2013-05-24T00:00:00Z'),
    });
    // Cross-checked with an independent Python SigV4 implementation
    // (hashlib/hmac) producing the identical signature for these inputs.
    expect(url).toContain(
      'X-Amz-Signature=6e848bd1eb6999ce153840e19741f7bc2fec9621c2ddebde65c394d3f09db377',
    );
    expect(url).toContain('X-Amz-Credential=AKIDEXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request');
  });

  it('encodes keys the AWS way', () => {
    expect(awsEncode('a b+c/d')).toBe('a%20b%2Bc%2Fd');
    expect(awsEncode("!'()*")).toBe('%21%27%28%29%2A');
  });
});

describe('APP_PASSWORD gate', () => {
  it('accepts its own cookie and rejects tampered/expired ones', () => {
    const cookie = makeAuthCookie('sahi-password').split(';')[0];
    const req = new Request('https://example.com/api/stream', {
      headers: { cookie },
    });
    expect(isAuthed(req, 'sahi-password')).toBe(true);
    expect(isAuthed(req, 'galat-password')).toBe(false);
    const tampered = new Request('https://example.com/api/stream', {
      headers: { cookie: cookie.slice(0, -2) + 'xx' },
    });
    expect(isAuthed(tampered, 'sahi-password')).toBe(false);
    expect(isAuthed(new Request('https://example.com/'), '')).toBe(true);
  });

  it('compares passwords', () => {
    expect(passwordMatches('abc', 'abc')).toBe(true);
    expect(passwordMatches('abc', 'abd')).toBe(false);
  });
});

describe('proxy range cap', () => {
  const cap = PROXY_MAX_RANGE_BYTES;
  it('caps open-ended and missing ranges', () => {
    expect(capRangeHeader(null)).toBe(`bytes=0-${cap - 1}`);
    expect(capRangeHeader('bytes=0-')).toBe(`bytes=0-${cap - 1}`);
    expect(capRangeHeader('bytes=1000000-')).toBe(`bytes=1000000-${1000000 + cap - 1}`);
  });
  it('keeps small ranges and caps large/suffix/multi ranges', () => {
    expect(capRangeHeader('bytes=10-99')).toBe('bytes=10-99');
    expect(capRangeHeader(`bytes=0-${cap * 3}`)).toBe(`bytes=0-${cap - 1}`);
    expect(capRangeHeader('bytes=-500')).toBe('bytes=-500');
    expect(capRangeHeader(`bytes=-${cap * 2}`)).toBe(`bytes=-${cap}`);
    expect(capRangeHeader('bytes=0-99,200-299')).toBe('bytes=0-99');
    expect(capRangeHeader('garbage')).toBe(`bytes=0-${cap - 1}`);
  });
});

describe('cookie strictness + COOKIE_SECRET', () => {
  it('rejects extra dot segments and non-numeric expiry', () => {
    const cookie = makeAuthCookie('pw', ' alag-secret '.trim()).split(';')[0];
    const ok = new Request('https://example.com/', { headers: { cookie } });
    expect(isAuthed(ok, 'pw', 'alag-secret')).toBe(true);
    expect(isAuthed(ok, 'pw', 'doosra-secret')).toBe(false);
    const extra = new Request('https://example.com/', { headers: { cookie: cookie + '.extra' } });
    expect(isAuthed(extra, 'pw', 'alag-secret')).toBe(false);
    const badExp = new Request('https://example.com/', {
      headers: { cookie: 'audiobook_auth=abc.def' },
    });
    expect(isAuthed(badExp, 'pw', 'alag-secret')).toBe(false);
  });
});

describe('login rate limit', () => {
  it('blocks after 10 failures in the window, clears on success', () => {
    const key = 'test-ip';
    clearLoginFailures(key);
    for (let i = 0; i < 10; i++) recordLoginFailure(key, 1000);
    expect(loginRateLimited(key, 1000)).toBe(true);
    expect(loginRateLimited(key, 1000 + 16 * 60 * 1000)).toBe(false);
    clearLoginFailures(key);
    expect(loginRateLimited(key, 1000)).toBe(false);
  });
});
