export {};

const [token, forwardTo, base = 'http://localhost:3000'] = process.argv.slice(2);
if (!token || !forwardTo) {
    console.error('Usage: npx tsx cli/listen.ts <token> <forward-url> [hookbox-url]');
    process.exit(1);
}

async function listen() {
    const res = await fetch(`${base}/api/endpoints/${token}/stream`);
    if (!res.ok) {
        console.error(`Could not open the stream: HTTP ${res.status}. Is the token valid, unexpired, and from an anonymous endpoint?`);
        process.exit(1);
    }
    console.log(`Listening on ${base}/h/${token}, forwarding to ${forwardTo}`);

    const decoder = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body as any) {
        buf += decoder.decode(chunk, { stream: true });
        let i: number;
        while ((i = buf.indexOf('\n\n')) >= 0) {
            const frame = buf.slice(0, i);
            buf = buf.slice(i + 2);
            const line = frame.split('\n').find((l) => l.startsWith('data: '));
            if (!line) continue;

            const ev = JSON.parse(line.slice(6));
            const d = await (await fetch(`${base}/api/endpoints/${token}/requests/${ev.id}`)).json();
            const noBody = d.method === 'GET' || d.method === 'HEAD';
            try {
                await fetch(forwardTo + d.path, {
                    method: d.method,
                    headers: { 'content-type': d.content_type ?? 'application/octet-stream' },
                    body: noBody ? undefined : Buffer.from(d.body_base64, 'base64'),
                });
                console.log(d.method, d.path, '->', forwardTo);
            } catch (err) {
                console.error('Forward failed (is your local server running?):', (err as Error).message);
            }
        }
    }
}

for (;;) {
    try {
        await listen();
        console.log('Stream closed.');
    } catch (err) {
        console.error('Connection problem:', (err as Error).message);
    }
    console.log('Reconnecting in 3 seconds...');
    await new Promise((r) => setTimeout(r, 3000));
}