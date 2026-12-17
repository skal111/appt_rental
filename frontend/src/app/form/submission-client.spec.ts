import { TestBed } from '@angular/core/testing';
import { MAX_FILE_BYTES } from '@appart/shared';
import { LanguageService } from '../i18n/language.service';
import { FormStore } from './form.store';
import { xhrFileUploader } from './xhr-upload';
import {
  API_FETCH,
  FILE_UPLOADER,
  RETRY_DELAY,
  SubmissionClient,
  UPLOAD_CONCURRENCY,
  type FileUploader,
  type UploadTarget,
} from './submission-client';

const pdf = (name: string) => new File(['x'], name, { type: 'application/pdf' });

/**
 * Fills the Applicant with valid details, documents and one Furniture_Item.
 * @param store The form store to fill.
 */
function fillAlone(store: FormStore) {
  store.setText(0, 'fullName', 'Jane Doe');
  store.setText(0, 'email', 'jane@example.com');
  store.setText(0, 'phone', '+41 79 123 45 67');
  store.setIncome(0, 6000);
  for (const d of store.config.requiredDocuments) {
    const n = d.id === 'payslips' ? 3 : 1;
    store.addFiles(
      0,
      d.id,
      Array.from({ length: n }, (_, k) => pdf(`${d.id}${k}.pdf`)),
    );
  }
  store.moveInDate.set('2027-02-15');
  store.setFurniture(store.config.furnitureCatalog[0].id, true);
}

const refsOf = (store: FormStore) =>
  store.config.requiredDocuments.flatMap((d) =>
    Array.from({ length: d.id === 'payslips' ? 3 : 1 }, (_, n) => `p0/${d.id}/${n}`),
  );

const target = (ref: string, gen = 1): UploadTarget => ({
  fileRef: ref,
  partyIndex: 0,
  docId: ref.split('/')[1],
  url: `https://s3.test/${ref}?g=${gen}`,
  fields: { key: ref, gen: String(gen) },
});

type Body = { fileRefs: string[]; [k: string]: unknown };
type Route = (body: Body) => { status: number; body?: unknown };

/**
 * Fake API: routes keyed by path suffix; records every call.
 * @param opts Overrides for the fake API.
 * @param opts.routes Route handlers keyed by path suffix.
 * @param opts.upload Replacement file uploader.
 * @param opts.fetch Replacement fetch function.
 * @returns The SubmissionClient, the store, the recorded calls and uploads, and a max in-flight reader.
 */
function setup(
  opts: { routes?: Record<string, Route>; upload?: FileUploader; fetch?: typeof fetch } = {},
) {
  const calls: { path: string; body: Body }[] = [];
  const routes: Record<string, Route> = {
    '/submissions': () => ({
      status: 201,
      body: { submissionId: 'ID1', uploads: refsOf(store).map((r) => target(r)) },
    }),
    '/uploads': (b) => ({
      status: 200,
      body: { uploads: b.fileRefs.map((r: string) => target(r, 2)) },
    }),
    '/complete': () => ({ status: 200, body: {} }),
    ...opts.routes,
  };
  const fakeFetch = (async (input: string, init: RequestInit) => {
    const path = String(input).replace(/^\/api/, '');
    calls.push({ path, body: JSON.parse(init.body as string) });
    const key = path.endsWith('/uploads')
      ? '/uploads'
      : path.endsWith('/complete')
        ? '/complete'
        : path;
    const r = routes[key](calls.at(-1)!.body);
    return new Response(JSON.stringify(r.body ?? null), { status: r.status });
  }) as unknown as typeof fetch;
  const uploads: { url: string; fields: Record<string, string>; file: File }[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const upload: FileUploader =
    opts.upload ??
    (async (t, file, onProgress) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      onProgress(0.5);
      uploads.push({ ...t, file });
      inFlight--;
      return 204;
    });
  TestBed.configureTestingModule({
    providers: [
      { provide: API_FETCH, useValue: opts.fetch ?? fakeFetch },
      { provide: FILE_UPLOADER, useValue: upload },
      { provide: RETRY_DELAY, useValue: async () => undefined },
    ],
  });
  const store = TestBed.inject(FormStore);
  fillAlone(store);
  const client = TestBed.inject(SubmissionClient);
  return { client, store, calls, uploads, maxInFlight: () => maxInFlight };
}

describe('SubmissionClient', () => {
  beforeEach(() => sessionStorage.clear());

  it('runs the happy path and clears the form only when done', async () => {
    const { client, store, calls, uploads, maxInFlight } = setup();
    const states: string[] = [];
    const seen = setInterval(() => states.push(client.state()), 0);
    expect(client.state()).toBe('idle');
    await client.submit();
    clearInterval(seen);

    expect(client.state()).toBe('done');
    expect(calls.map((c) => c.path)).toEqual(['/submissions', '/submissions/ID1/complete']);
    expect(uploads.length).toBe(refsOf(store).length);
    expect(maxInFlight()).toBeLessThanOrEqual(UPLOAD_CONCURRENCY);
    expect(maxInFlight()).toBeGreaterThan(1);
    expect(store.parties()[0].fullName).toBe('');
    expect(store.furnitureIds()).toEqual([]);
  });

  it('sends metadata and furniture ids without prices or totals', async () => {
    const { client, calls, store } = setup();
    const firstId = store.config.furnitureCatalog[0].id;
    await client.submit();
    const body = calls[0].body as unknown as {
      furnitureIds: string[];
      lang: string;
      moveInDate: string;
      parties: { files: unknown[] }[];
    };
    expect(body.furnitureIds).toEqual([firstId]);
    expect(body.lang).toBe('fr');
    // No consent is collected any more, so none is sent.
    expect(body).not.toHaveProperty('consent');
    expect(body).not.toHaveProperty('coApplicantConsentConfirmed');
    expect(body.moveInDate).toBe('2027-02-15');
    expect(body.parties[0]).toMatchObject({
      fullName: 'Jane Doe',
      email: 'jane@example.com',
      declaredMonthlyIncomeChf: 6000,
    });
    expect(body.parties[0].files[0]).toEqual({
      docId: expect.any(String),
      name: expect.any(String),
      type: 'application/pdf',
      size: 1,
    });
    const json = JSON.stringify(body);
    expect(json).not.toMatch(/price|total/i);
  });

  it('retries a failed upload and succeeds', async () => {
    let failures = 2;
    const upload: FileUploader = async () => (failures-- > 0 ? 500 : 204);
    const { client } = setup({ upload });
    await client.submit();
    expect(client.state()).toBe('done');
  });

  it('fails with an upload error after 3 retries and keeps the form data; a later retry resumes', async () => {
    let attempts = 0;
    let broken = true;
    const upload: FileUploader = async (t) => {
      if (broken && t.fields['key'] === 'p0/payslips/0') {
        attempts++;
        return 500;
      }
      return 204;
    };
    const { client, store, calls } = setup({ upload });
    await client.submit();
    expect(attempts).toBe(4); // 1 try + 3 retries
    expect(client.state()).toBe('failed');
    expect(client.error()).toBe('upload');
    expect(store.parties()[0].fullName).toBe('Jane Doe');

    broken = false;
    await client.submit();
    expect(client.state()).toBe('done');
    expect(calls.filter((c) => c.path === '/submissions').length).toBe(1);
  });

  it('asks for a fresh URL when the presigned URL expired (403) and uses it', async () => {
    const used: string[] = [];
    const upload: FileUploader = async (t) => {
      used.push(`${t.fields['key']}:${t.fields['gen']}`);
      return t.fields['gen'] === '1' && t.fields['key'] === 'p0/payslips/1' ? 403 : 204;
    };
    const { client, calls } = setup({ upload });
    await client.submit();
    expect(client.state()).toBe('done');
    const refresh = calls.find((c) => c.path === '/submissions/ID1/uploads');
    expect(refresh?.body).toEqual({ fileRefs: ['p0/payslips/1'] });
    expect(used).toContain('p0/payslips/1:2');
  });

  it('on 409 redoes only the listed files, then completes', async () => {
    let completes = 0;
    const uploaded: string[] = [];
    const upload: FileUploader = async (t) => {
      uploaded.push(t.fields['key'] + ':' + t.fields['gen']);
      return 204;
    };
    const { client, calls, store } = setup({
      upload,
      routes: {
        '/complete': () =>
          ++completes === 1
            ? {
                status: 409,
                body: {
                  error: 'FILES_INVALID',
                  files: ['p0/payslips/2', { fileRef: 'p0/payslips/0' }],
                },
              }
            : { status: 200, body: {} },
      },
    });
    await client.submit();
    expect(client.state()).toBe('done');
    expect(completes).toBe(2);
    const refresh = calls.find((c) => c.path.endsWith('/uploads'));
    expect(refresh?.body.fileRefs.sort()).toEqual(['p0/payslips/0', 'p0/payslips/2']);
    expect(uploaded.filter((u) => u.endsWith(':2')).sort()).toEqual([
      'p0/payslips/0:2',
      'p0/payslips/2:2',
    ]);
    expect(uploaded.length).toBe(refsOf(store).length + 2);
  });

  it('reports 429 on declare as rateLimited and keeps data; retry then works', async () => {
    let limited = true;
    const { client, store } = setup({
      routes: {
        '/submissions': () =>
          limited
            ? { status: 429 }
            : {
                status: 201,
                body: { submissionId: 'ID1', uploads: refsOf(store).map((r) => target(r)) },
              },
      },
    });
    await client.submit();
    expect(client.state()).toBe('failed');
    expect(client.error()).toBe('rateLimited');
    expect(store.parties()[0].fullName).toBe('Jane Doe');
    limited = false;
    await client.submit();
    expect(client.state()).toBe('done');
    expect(client.error()).toBeNull();
  });

  it('reports an unavailable API (503) as closed', async () => {
    const { client } = setup({ routes: { '/submissions': () => ({ status: 503 }) } });
    await client.submit();
    expect(client.state()).toBe('failed');
    expect(client.error()).toBe('closed');
  });

  it('reports a network failure', async () => {
    const { client } = setup({
      fetch: (() => Promise.reject(new TypeError('fail'))) as unknown as typeof fetch,
    });
    await client.submit();
    expect(client.state()).toBe('failed');
    expect(client.error()).toBe('network');
  });

  it('blocks a total over 50 MB before any request', async () => {
    const { client, store, calls } = setup();
    for (const list of Object.values(store.parties()[0].files)) {
      for (const f of list) Object.defineProperty(f, 'size', { value: MAX_FILE_BYTES });
    }
    await client.submit();
    expect(calls.length).toBe(0);
    expect(client.state()).toBe('failed');
    expect(client.error()).toBe('totalTooLarge');
  });

  it('localized messages exist in French and English for every error kind', () => {
    const lang = TestBed.inject(LanguageService);
    for (const code of [
      'closed',
      'rateLimited',
      'network',
      'validation',
      'upload',
      'server',
      'fileTooLarge',
      'totalTooLarge',
    ]) {
      for (const l of ['fr', 'en'] as const) {
        lang.setLang(l);
        expect(lang.t(`submit.error.${code}` as never)).toBeTruthy();
      }
    }
  });
});

describe('xhrFileUploader', () => {
  it('appends the presigned fields before the file and resolves with the status', async () => {
    const order: string[] = [];
    class FakeXhr {
      status = 204;
      upload: { onprogress?: (e: unknown) => void } = {};
      onload?: () => void;
      onerror?: () => void;
      onabort?: () => void;
      open = vi.fn();
      send = (form: FormData) => {
        for (const [k] of form.entries()) order.push(k);
        this.upload.onprogress?.({ lengthComputable: true, loaded: 1, total: 2 });
        this.onload?.();
      };
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    try {
      const progress: number[] = [];
      const status = await xhrFileUploader(
        { url: 'https://s3.test', fields: { key: 'k', policy: 'p' } },
        pdf('a.pdf'),
        (f) => progress.push(f),
      );
      expect(status).toBe(204);
      expect(order).toEqual(['key', 'policy', 'file']);
      expect(progress).toEqual([0.5]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
