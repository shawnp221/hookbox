export const config = {
    port: Number(process.env.PORT ?? 3000),
    host: process.env.HOST ?? '127.0.0.1',
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://hookbox:hookbox@localhost:5439/hookbox',
    publicUrl: process.env.PUBLIC_URL ?? 'http://localhost:3000',
    isProd: process.env.NODE_ENV === 'production',
    github: {
        clientId: process.env.GITHUB_CLIENT_ID ?? '',
        clientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
    },
    limits: {
        maxBodyBytes: 256 * 1024,
        ipFloodPerMin: Number(process.env.IP_FLOOD_PER_MIN ?? 600),
        anon: { lifetimeHours: 24, maxRequests: 200, maxEndpointsPerIp: 3,
            capturePerMin: Number(process.env.ANON_CAPTURE_PER_MIN ?? 60) },
        user: { lifetimeHours: 24 * 7, maxRequests: 1000, maxEndpoints: 20,
            capturePerMin: Number(process.env.USER_CAPTURE_PER_MIN ?? 300) },
        replayPerMin: 10,
    },
};