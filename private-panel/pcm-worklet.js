const chunkLength = Math.round(sampleRate / 10);

class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super();
    this.chunk = new Float32Array(chunkLength);
    this.used = 0;
  }

  process(inputs, outputs) {
    const channels = inputs[0];
    for (let i = 0; i < outputs[0][0].length; i++) {
      let sample = 0;
      for (const channel of channels) sample += channel[i];
      this.chunk[this.used++] = channels.length ? sample / channels.length : 0;
      if (this.used === this.chunk.length) {
        const endFrame = currentFrame + i + 1;
        this.port.postMessage({samples: this.chunk, endFrame}, [this.chunk.buffer]);
        this.chunk = new Float32Array(chunkLength);
        this.used = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-tap', PcmTap);
