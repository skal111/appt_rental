import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { xhrFileUploader } from './xhr-upload';

class FakeXhr {
  static last: FakeXhr;
  method = '';
  url = '';
  body: FormData | undefined;
  status = 0;
  upload: {
    onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
  } = {
    onprogress: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  constructor() {
    FakeXhr.last = this;
  }
  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }
  send(body: FormData): void {
    this.body = body;
  }
}

describe('xhrFileUploader', () => {
  const target = { url: 'https://bucket.example/', fields: { key: 'k', policy: 'p' } };
  const file = new File(['x'], 'a.pdf', { type: 'application/pdf' });

  beforeEach(() => {
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the presigned fields first and the file last', async () => {
    const promise = xhrFileUploader(target, file, () => undefined);
    const xhr = FakeXhr.last;
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe(target.url);
    expect([...(xhr.body as FormData).keys()]).toEqual(['key', 'policy', 'file']);
    xhr.status = 204;
    xhr.onload?.();
    await expect(promise).resolves.toBe(204);
  });

  it('reports progress as a fraction and ignores unknown totals', () => {
    const progress: number[] = [];
    void xhrFileUploader(target, file, (p) => progress.push(p));
    const { upload } = FakeXhr.last;
    upload.onprogress?.({ lengthComputable: true, loaded: 25, total: 100 });
    upload.onprogress?.({ lengthComputable: false, loaded: 50, total: 0 });
    upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 0 });
    expect(progress).toEqual([0.25]);
  });

  it('rejects with NETWORK on a network error', async () => {
    const promise = xhrFileUploader(target, file, () => undefined);
    FakeXhr.last.onerror?.();
    await expect(promise).rejects.toThrow('NETWORK');
  });

  it('rejects with ABORTED when aborted', async () => {
    const promise = xhrFileUploader(target, file, () => undefined);
    FakeXhr.last.onabort?.();
    await expect(promise).rejects.toThrow('ABORTED');
  });
});
