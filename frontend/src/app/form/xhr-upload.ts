import type { FileUploader } from './submission-client';

/**
 * Browser implementation of `FileUploader`: multipart/form-data POST to a
 * presigned S3 target. XMLHttpRequest is used because `fetch` has no upload progress.
 * The presigned `fields` come first and the file last, as S3 requires.
 * @param target Presigned S3 target with its URL and form fields.
 * @param file The file to upload.
 * @param onProgress Called with the uploaded fraction, between 0 and 1.
 * @returns A promise of the HTTP status code of the S3 response.
 */
export const xhrFileUploader: FileUploader = (target, file, onProgress) =>
  new Promise((resolve, reject) => {
    const form = new FormData();
    for (const [key, value] of Object.entries(target.fields)) form.append(key, value);
    form.append('file', file);
    const xhr = new XMLHttpRequest();
    xhr.open('POST', target.url);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(e.loaded / e.total);
    };
    xhr.onload = () => resolve(xhr.status);
    xhr.onerror = () => reject(new Error('NETWORK'));
    xhr.onabort = () => reject(new Error('ABORTED'));
    xhr.send(form);
  });
