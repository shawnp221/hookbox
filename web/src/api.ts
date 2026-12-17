export type Summary = { id: number; method: string; path: string; content_type: string | null; received_at: string; size: number };
export type Detail = Summary & {
    query: Record<string, string>;
    headers: Record<string, string | string[]>;
    body_text: string | null;
    body_base64: string;
    source_ip: string | null;
};
export type User = { id: number; login: string };

async function json<T>(res: Response): Promise<T> {
    if (!res.ok) throw new Error(String(res.status));
    return res.json() as Promise<T>;
}

export const createEndpoint = () =>
    fetch('/api/endpoints', { method: 'POST' }).then((r) => json<{ token: string; url: string; expires_at: string }>(r));

export const listRequests = (token: string, params: URLSearchParams) =>
    fetch(`/api/endpoints/${token}/requests?${params}`).then((r) => json<{ items: Summary[]; next_cursor: number | null }>(r));

export const getRequest = (token: string, id: number) =>
    fetch(`/api/endpoints/${token}/requests/${id}`).then((r) => json<Detail>(r));

// Returns { user: null } until Step 9 adds the route.
export const getMe = () =>
    fetch('/api/me').then((r) => (r.ok ? (r.json() as Promise<{ user: User | null }>) : { user: null }));