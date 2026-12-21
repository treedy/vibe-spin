import '@testing-library/jest-dom';

const nativeFetch = globalThis.fetch;

// Prevent unmocked relative `/api/auth/me` probes in non-auth App tests from
// rejecting via Node's undici fetch or causing out-of-act state updates after
// synchronous renders. Auth tests override `globalThis.fetch` explicitly.
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;

  if (url === '/api/auth/me') {
    return new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal;
      if (!signal) {
        return;
      }
      if (signal.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }
      signal.addEventListener(
        'abort',
        () => {
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    });
  }

  return nativeFetch(input, init);
}) as typeof fetch;
