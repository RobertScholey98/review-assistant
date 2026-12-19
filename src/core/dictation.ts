/** The desktop bridge only accepts microphone frames for the active recording. */
export interface Dictation {
  start(id: string): Promise<void>;
  feed(id: string, samples: Float32Array): Promise<string>;
  finish(id: string): Promise<string>;
  cancel(id: string): Promise<void>;
  progress(listener: (id: string, status: string) => void): () => void;
}
