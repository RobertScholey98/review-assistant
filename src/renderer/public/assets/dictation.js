// The AudioContext resamples microphone audio to 16 kHz mono. Transfer batches
// rather than crossing the renderer boundary for every 128-sample render quantum.
class DictationFrames extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frame = new Float32Array(3200);
    this.offset = 0;
    this.port.onmessage = () => {
      if (this.offset) this.port.postMessage(this.frame.slice(0, this.offset));
      this.port.postMessage(null);
      this.done = true;
    };
  }
  process(inputs) {
    if (this.done) return false;
    const samples = inputs[0]?.[0];
    if (!samples) return true;
    for (const sample of samples) {
      this.frame[this.offset++] = sample;
      if (this.offset === this.frame.length) {
        this.port.postMessage(this.frame, [this.frame.buffer]);
        this.frame = new Float32Array(3200);
        this.offset = 0;
      }
    }
    return true;
  }
}
registerProcessor("dictation-frames", DictationFrames);
