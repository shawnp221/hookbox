export const config = {
    port: Number(process.env.PORT ?? 3000),
    databaseUrl: process.env.DATABASE_URL ?? 'postgres://hookbox:hookbox@localhost:5432/hookbox',
    publicUrl: process.env.PUBLIC_URL ?? 'http://localhost:3000',
    isProd: process.env.NODE_ENV === 'production',
    github: {
        clientId: process.env.GITHUB_CLIENT_ID ?? '',
        clientSecret: process.env.GITHUB_CLIENT_SECRET ?? '',
    },
    limits: {
        maxBodyBytes: 256 * 1024,
        anon: { lifetimeHours: 24, maxRequests: 200, capturePerMin: 60, maxEndpointsPerIp: 3 },
        user: { lifetimeHours: 24 * 7, maxRequests: 1000, capturePerMin: 300, maxEndpoints: 20 },
        replayPerMin: 10,
    },
};