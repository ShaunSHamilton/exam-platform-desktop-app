/** Passes sound on in short batches of 16-bit samples, with the time. Runs on the audio thread. */
class Tap extends AudioWorkletProcessor {
  batch = new Int16Array(4096);
  filled = 0;

  process([[samples = []]]) {
    for (const sample of samples) {
      this.batch[this.filled++] = Math.max(-1, Math.min(1, sample)) * 32767;
      if (this.filled < this.batch.length) continue;
      this.port.postMessage({ samples: this.batch.slice(), at: currentTime * 1000 });
      this.filled = 0;
    }
    return true;
  }
}
registerProcessor("tap", Tap);
