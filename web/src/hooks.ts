import { useEffect, useState } from 'react';
import { listRequests, type Summary } from './api';

const merge = (a: Summary[], b: Summary[]) => {
    const byId = new Map<number, Summary>();
    [...a, ...b].forEach((x) => byId.set(x.id, x));
    return Array.from(byId.values()).sort((x, y) => y.id - x.id);
};

export function useLiveRequests(token: string, method: string, q: string) {
    const [items, setItems] = useState<Summary[]>([]);
    const [cursor, setCursor] = useState<number | null>(null);
    const [connected, setConnected] = useState(false);

    const params = (extra: Record<string, string> = {}) => {
        const p = new URLSearchParams({ limit: '50', ...extra });
        if (method) p.set('method', method);
        if (q) p.set('q', q);
        return p;
    };

    useEffect(() => {
        let cancelled = false;
        setItems([]);
        listRequests(token, params()).then((r) => {
            if (cancelled) return;
            setItems((prev) => merge(prev, r.items)); // merge: a live event may have arrived first
            setCursor(r.next_cursor);
        });

        const es = new EventSource(`/api/endpoints/${token}/stream`);
        es.onopen = () => setConnected(true);
        es.onerror = () => setConnected(false); // the browser reconnects and sends Last-Event-ID by itself
        es.addEventListener('request', (e) => {
            if (q) return; // text search is server-side only, so live events pause while searching
            const ev = JSON.parse((e as MessageEvent).data) as Summary;
            if (method && ev.method !== method) return;
            setItems((prev) => merge(prev, [ev]));
        });
        return () => { cancelled = true; es.close(); };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [token, method, q]);

    async function loadMore() {
        if (cursor === null) return;
        const r = await listRequests(token, params({ before: String(cursor) }));
        setItems((prev) => merge(prev, r.items));
        setCursor(r.next_cursor);
    }

    return { items, connected, hasMore: cursor !== null, loadMore };
}