'use client';

/**
 * One call shape for every Earned Bids write: send JSON, or a form when a file
 * goes with it, and tell the operator plainly whether it was applied or is
 * waiting for a second approver — maker-checker answers `pending: true` rather
 * than an error.
 */
export async function sendEarnedChange(
  url: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown
): Promise<{ ok: boolean; pending: boolean; message?: string; data: any }> {
  // The browser writes a form's own content type, boundary included.
  const json = body !== undefined && !(body instanceof FormData);
  try {
    const response = await fetch(url, {
      method,
      headers: json ? { 'Content-Type': 'application/json' } : undefined,
      body: json ? JSON.stringify(body) : (body as FormData | undefined),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return { ok: false, pending: false, message: data?.error, data };
    return { ok: true, pending: Boolean(data?.pending), message: data?.message, data };
  } catch {
    return { ok: false, pending: false, message: 'Network error. Please try again.', data: {} };
  }
}
