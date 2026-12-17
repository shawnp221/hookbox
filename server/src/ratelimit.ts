const windows = new Map<string, { count: number; resetAt: number }>();

export function hit(key: string, limit: number, windowMs = 60_000) {
    const now = Date.now();
    let w = windows.get(key);
    if (!w || w.resetAt <= now) {
        w = { count: 0, resetAt: now + windowMs };
        windows.set(key, w);
    }
    w.count++;
    return { allowed: w.count <= limit, retryAfter: Math.ceil((w.resetAt - now) / 1000) };
}

// Drop expired windows so the map cannot grow forever.
setInterval(() => {
    const now = Date.now();
    for (const [k, w] of windows) if (w.resetAt <= now) windows.delete(k);
}, 60_000).unref();