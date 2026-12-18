import { describe, expect, it } from 'vitest';
import { isPrivateIp, validateTarget } from './replay.js';

describe('isPrivateIp', () => {
    it.each([
        '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '0.0.0.0',
        '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    ])('blocks %s', (ip) => expect(isPrivateIp(ip)).toBe(true));

    it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111'])(
        'allows %s', (ip) => expect(isPrivateIp(ip)).toBe(false));
});

describe('validateTarget', () => {
    it.each(['ftp://example.com', 'file:///etc/passwd', 'javascript:alert(1)'])(
        'rejects scheme in %s', (u) => expect(() => validateTarget(u)).toThrow('scheme_not_allowed'));

    it.each([
        'http://127.0.0.1/', 'http://localhost/', 'http://[::1]/', 'http://2130706433/',
        'http://0x7f.1/', 'http://169.254.169.254/latest/meta-data/',
    ])('rejects %s', (u) => expect(() => validateTarget(u)).toThrow('blocked_address'));

    it('rejects garbage', () => expect(() => validateTarget('not a url')).toThrow('invalid_url'));
    it('accepts a public https URL', () => expect(validateTarget('https://example.com/hook').hostname).toBe('example.com'));
});