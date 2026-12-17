import { Injectable, InjectionToken, computed, inject, signal } from '@angular/core';
import { MAX_FILE_BYTES, MAX_TOTAL_BYTES } from '@appart/shared';
import { LanguageService } from '../i18n/language.service';
import { FormStore } from './form.store';
import { xhrFileUploader } from './xhr-upload';

export type SubmissionState = 'idle' | 'declaring' | 'uploading' | 'confirming' | 'done' | 'failed';

/** Why a submission failed. Each kind maps to one localized message. */
export type SubmissionErrorKind =
  | 'closed' // API unavailable (kill switch active)
  | 'rateLimited' // 429
  | 'network'
  | 'validation' // 400
  | 'upload' // a file could not be uploaded
  | 'server'
  | 'fileTooLarge'
  | 'totalTooLarge';

export const SUBMISSION_ERROR_KEYS = {
  closed: 'submit.error.closed',
  rateLimited: 'submit.error.rateLimited',
  network: 'submit.error.network',
  validation: 'submit.error.validation',
  upload: 'submit.error.upload',
  server: 'submit.error.server',
  fileTooLarge: 'submit.error.fileTooLarge',
  totalTooLarge: 'submit.error.totalTooLarge',
} as const satisfies Record<SubmissionErrorKind, string>;

/** Presigned POST target returned by the API. */
export interface UploadTarget {
  fileRef: string;
  partyIndex: number;
  docId: string;
  url: string;
  fields: Record<string, string>;
}

/** Posts one file to a presigned target. Resolves with the HTTP status; rejects on network failure. */
export type FileUploader = (
  target: Pick<UploadTarget, 'url' | 'fields'>,
  file: File,
  onProgress: (fraction: number) => void,
) => Promise<number>;

export const API_BASE_URL = new InjectionToken<string>('API_BASE_URL', {
  providedIn: 'root',
  factory: () => '/api',
});
export const API_FETCH = new InjectionToken<typeof fetch>('API_FETCH', {
  providedIn: 'root',
  factory: () => (input, init) => globalThis.fetch(input, init),
});
export const FILE_UPLOADER = new InjectionToken<FileUploader>('FILE_UPLOADER', {
  providedIn: 'root',
  factory: () => xhrFileUploader,
});
/** Waits before a retry; override in tests. */
export const RETRY_DELAY = new InjectionToken<(attempt: number) => Promise<void>>('RETRY_DELAY', {
  providedIn: 'root',
  factory: () => (attempt) => new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt)),
});

export const UPLOAD_CONCURRENCY = 3;
export const MAX_FILE_RETRIES = 3;
/** Maximum number of `complete` rounds that redo problem files. */
export const MAX_COMPLETE_ROUNDS = 3;

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: unknown,
  ) {
    super(`API_${status}`);
  }
}

class UploadFailedError extends Error {
  constructor() {
    super('UPLOAD_FAILED');
  }
}

interface PendingFile {
  fileRef: string;
  file: File;
  target: UploadTarget | null;
}

/**
 * Runs the three-step submission: declare (`POST /submissions`), upload each
 * file to its presigned POST, confirm (`POST /submissions/{id}/complete`).
 * The FormStore keeps all data and files until the state reaches `done`, so a
 * failed submission can be retried without re-entering anything.
 */
@Injectable({ providedIn: 'root' })
export class SubmissionClient {
  private readonly store = inject(FormStore);
  private readonly i18n = inject(LanguageService);
  private readonly base = inject(API_BASE_URL);
  private readonly doFetch = inject(API_FETCH);
  private readonly uploadFile = inject(FILE_UPLOADER);
  private readonly delay = inject(RETRY_DELAY);

  private readonly _state = signal<SubmissionState>('idle');
  readonly state = this._state.asReadonly();
  private readonly _error = signal<SubmissionErrorKind | null>(null);
  readonly error = this._error.asReadonly();
  /** Upload progress per file reference, 0 to 1. */
  private readonly _progress = signal<Record<string, number>>({});
  readonly progress = this._progress.asReadonly();
  /** Overall upload progress, 0 to 1. */
  readonly overallProgress = computed(() => {
    const values = Object.values(this._progress());
    return values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length;
  });
  readonly busy = computed(() => ['declaring', 'uploading', 'confirming'].includes(this._state()));

  /** Submission id once declared; kept so a retry resumes instead of declaring again. */
  private submissionId: string | null = null;
  private files = new Map<string, PendingFile>();
  private uploaded = new Set<string>();

  /**
   * Starts, or after a failure resumes, the submission. Ignored while busy or done.
   * @returns A promise that resolves when the submission has finished or failed.
   */
  async submit(): Promise<void> {
    if (this.busy() || this._state() === 'done') return;
    if (!this.store.canSubmit()) return;
    this._error.set(null);
    try {
      if (this.submissionId === null) {
        const tooBig = this.checkSizes();
        if (tooBig) return this.fail(tooBig);
        await this.declare();
      } else {
        await this.refreshAll();
      }
      await this.uploadAndConfirm();
      this._state.set('done');
      this.store.reset();
      this.reset();
    } catch (err) {
      this.fail(this.classify(err));
    }
  }

  /**
   * Browser-side limits, checked before step 1: 10 MB per file, 50 MB in total.
   * @returns The error kind when a limit is exceeded, otherwise null.
   */
  private checkSizes(): SubmissionErrorKind | null {
    let total = 0;
    for (const party of this.store.parties()) {
      for (const list of Object.values(party.files)) {
        for (const f of list) {
          if (f.size > MAX_FILE_BYTES) return 'fileTooLarge';
          total += f.size;
        }
      }
    }
    return total > MAX_TOTAL_BYTES ? 'totalTooLarge' : null;
  }

  /** Step 1: send metadata and furniture ids (never prices or totals). */
  private async declare(): Promise<void> {
    this._state.set('declaring');
    const config = this.store.config;
    // File order inside a document defines the `n` of each fileRef (`p{party}/{docId}/{n}`).
    const files = new Map<string, PendingFile>();
    const parties = this.store.parties().map((p, partyIndex) => ({
      fullName: p.fullName.trim(),
      email: p.email.trim(),
      phone: p.phone.trim(),
      declaredMonthlyIncomeChf: p.income,
      files: config.requiredDocuments.flatMap((doc) =>
        (p.files[doc.id] ?? []).map((file, n) => {
          files.set(`p${partyIndex}/${doc.id}/${n}`, {
            fileRef: `p${partyIndex}/${doc.id}/${n}`,
            file,
            target: null,
          });
          return { docId: doc.id, name: file.name, type: file.type, size: file.size };
        }),
      ),
    }));
    const res = await this.post<{ submissionId: string; uploads: UploadTarget[] }>('/submissions', {
      moveInDate: this.store.moveInDate(),
      lang: this.i18n.lang(),
      parties,
      furnitureIds: [...this.store.furnitureIds()],
    });
    for (const u of res.uploads) {
      const f = files.get(u.fileRef);
      if (f) f.target = u;
    }
    this.files = files;
    this.uploaded = new Set();
    this.submissionId = res.submissionId;
    this._progress.set(Object.fromEntries([...files.keys()].map((k) => [k, 0])));
  }

  /** On resume, get fresh targets for every file that is not uploaded yet. */
  private async refreshAll(): Promise<void> {
    const refs = [...this.files.keys()].filter((r) => !this.uploaded.has(r));
    await this.refreshTargets(refs);
  }

  private async uploadAndConfirm(): Promise<void> {
    let pending = [...this.files.keys()].filter((r) => !this.uploaded.has(r));
    for (let round = 0; ; round++) {
      this._state.set('uploading');
      await this.uploadAll(pending);
      this._state.set('confirming');
      try {
        await this.post(`/submissions/${this.submissionId}/complete`, {});
        return;
      } catch (err) {
        if (!(err instanceof ApiError) || err.status !== 409) throw err;
        const problems = this.problemRefs(err.body);
        if (problems.length === 0 || round + 1 >= MAX_COMPLETE_ROUNDS)
          throw new UploadFailedError();
        // Redo only the listed files, with fresh URLs.
        for (const ref of problems) {
          this.uploaded.delete(ref);
          this._progress.update((p) => ({ ...p, [ref]: 0 }));
        }
        await this.refreshTargets(problems);
        pending = problems;
      }
    }
  }

  /**
   * File references named by a 409 body: `{ files: [ref | { fileRef }] }`.
   * @param body Parsed JSON body of the 409 response.
   * @returns The distinct file references named in the body.
   */
  private problemRefs(body: unknown): string[] {
    const list = (body as { files?: unknown } | null)?.files;
    if (!Array.isArray(list)) return [];
    const refs = list
      .map((x) => (typeof x === 'string' ? x : (x as { fileRef?: unknown } | null)?.fileRef))
      .filter((x): x is string => typeof x === 'string' && this.files.has(x));
    return [...new Set(refs)];
  }

  private async refreshTargets(refs: string[]): Promise<void> {
    if (refs.length === 0) return;
    const res = await this.post<{ uploads: UploadTarget[] }>(
      `/submissions/${this.submissionId}/uploads`,
      {
        fileRefs: refs,
      },
    );
    for (const u of res.uploads) {
      const f = this.files.get(u.fileRef);
      if (f) f.target = u;
    }
  }

  /**
   * Uploads the files with at most `UPLOAD_CONCURRENCY` in flight.
   * @param refs References of the files to upload.
   * @returns A promise that resolves when all uploads have succeeded.
   */
  private async uploadAll(refs: string[]): Promise<void> {
    const queue = [...refs];
    let failure: unknown = null;
    const worker = async () => {
      while (failure === null) {
        const ref = queue.shift();
        if (ref === undefined) return;
        try {
          await this.uploadOne(this.files.get(ref)!);
          this.uploaded.add(ref);
        } catch (err) {
          failure ??= err;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, queue.length) }, worker));
    if (failure !== null) throw failure;
  }

  /**
   * One file: up to `MAX_FILE_RETRIES` retries; an expired URL (403) is replaced first.
   * @param item The pending file to upload.
   * @returns A promise that resolves when the file is uploaded.
   */
  private async uploadOne(item: PendingFile): Promise<void> {
    for (let attempt = 0; ; attempt++) {
      let status: number;
      try {
        status = await this.uploadFile(item.target!, item.file, (fraction) =>
          this._progress.update((p) => ({ ...p, [item.fileRef]: fraction })),
        );
      } catch {
        status = 0;
      }
      if (status >= 200 && status < 300) {
        this._progress.update((p) => ({ ...p, [item.fileRef]: 1 }));
        return;
      }
      const retryable =
        status === 0 || status === 403 || status === 408 || status === 429 || status >= 500;
      if (!retryable || attempt >= MAX_FILE_RETRIES) throw new UploadFailedError();
      this._progress.update((p) => ({ ...p, [item.fileRef]: 0 }));
      if (status === 403) await this.refreshTargets([item.fileRef]);
      else await this.delay(attempt);
    }
  }

  private async post<T>(path: string, body: unknown): Promise<T> {
    let res: Response;
    try {
      res = await this.doFetch(`${this.base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, null);
    }
    const parsed: unknown = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, parsed);
    return parsed as T;
  }

  private classify(err: unknown): SubmissionErrorKind {
    if (err instanceof UploadFailedError) return 'upload';
    if (err instanceof ApiError) {
      if (err.status === 0) return 'network';
      if (err.status === 429) return 'rateLimited';
      if (err.status === 400) return 'validation';
      if (err.status === 502 || err.status === 503 || err.status === 504) return 'closed';
    }
    return 'server';
  }

  private fail(kind: SubmissionErrorKind): void {
    this._error.set(kind);
    this._state.set('failed');
  }

  /** Forgets the declared submission (after `done`). */
  private reset(): void {
    this.submissionId = null;
    this.files = new Map();
    this.uploaded = new Set();
    this._progress.set({});
  }
}
