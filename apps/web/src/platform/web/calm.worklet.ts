/** `Calm` where the browser makes its sound. A script of its own: `effects.ts` loads it. */
import { Calm } from '../../core/media/calm';

declare const sampleRate: number;
declare const AudioWorkletProcessor: { new (): { readonly port: MessagePort } };
declare function registerProcessor(name: string, processor: new () => object): void;

registerProcessor(
  'bard-calm',
  class extends AudioWorkletProcessor {
    private readonly calm = new Calm(sampleRate);
    private on = false;

    constructor() {
      super();
      this.port.onmessage = (e: MessageEvent<boolean>) => void (this.on = e.data);
    }

    process([input]: Float32Array[][], [output]: Float32Array[][]): boolean {
      this.calm.process(input ?? [], output ?? [], this.on);
      return true;
    }
  },
);
