import http from 'k6/http';
import { check } from 'k6';

export const options = {
    scenarios: {
        steady: { executor: 'constant-arrival-rate', rate: 100, timeUnit: '1s', duration: '30s', preAllocatedVUs: 20 },
    },
    thresholds: { http_req_duration: ['p(95)<100'] },
};

export default function () {
    const res = http.post(__ENV.URL, JSON.stringify({ hello: 'world' }), {
        headers: { 'Content-Type': 'application/json' },
    });
    check(res, { 'status 200': (r) => r.status === 200 });
}