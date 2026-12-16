import { EventEmitter } from 'node:events';

export type CapturedEvent = {
    id: number; method: string; path: string;
    content_type: string | null; received_at: string; size: number;
};

const emitter = new EventEmitter();
emitter.setMaxListeners(0);

export const publish = (endpointId: number, ev: CapturedEvent) => emitter.emit(`ep:${endpointId}`, ev);

export function subscribe(endpointId: number, fn: (ev: CapturedEvent) => void) {
    emitter.on(`ep:${endpointId}`, fn);
    return () => emitter.off(`ep:${endpointId}`, fn);
}