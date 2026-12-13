// The eight-second remote test uses the same encoder as a broadcast. Keep
// its short playback sample in RAM, including while FFmpeg is writing it.
export class MemoryPreviews {
  constructor({ capacity = 64 * 1024 * 1024, perPreview = 16 * 1024 * 1024 } = {}) {
    this.capacity = capacity;
    this.perPreview = perPreview;
    this.used = 0;
    this.completed = new Map();
  }

  capture(stream, job) {
    let chunks = [], size = 0, error = '';
    const discard = () => {
      this.used -= size;
      size = 0;
      chunks = [];
      job.output = null;
    };
    const onData = chunk => {
      if (error) return;
      if (size + chunk.length <= this.perPreview) {
        for (const oldJob of this.completed.keys()) {
          if (this.used + chunk.length <= this.capacity) break;
          this.forget(oldJob);
        }
        if (this.used + chunk.length <= this.capacity) {
          chunks.push(chunk);
          size += chunk.length;
          this.used += chunk.length;
          return;
        }
      }
      error = 'O teste excedeu a memória reservada para pré-visualizações.';
      discard();
    };
    const onError = () => {
      error = 'Não foi possível ler o vídeo de teste do codificador.';
      discard();
    };
    stream.on('data', onData);
    stream.on('error', onError);
    return {
      finish: success => {
        stream.off('data', onData);
        stream.off('error', onError);
        if (!success || error || !size) {
          discard();
          return success ? error || 'O codificador não produziu vídeo para o teste.' : '';
        }
        this.completed.set(job, Buffer.concat(chunks, size));
        chunks = [];
        return '';
      }
    };
  }

  get(job) {
    return this.completed.get(job);
  }

  forget(job) {
    const bytes = this.completed.get(job);
    if (!bytes) return;
    this.completed.delete(job);
    this.used -= bytes.length;
    job.output = null;
  }

  clear() {
    for (const job of this.completed.keys()) this.forget(job);
  }
}
