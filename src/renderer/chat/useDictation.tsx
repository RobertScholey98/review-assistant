import { Check, Mic, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Hint } from "@/components/ui/tooltip";
import type { Dictation } from "../../core/dictation";
import { dictationShortcut } from "../navigation/keys";
import { listen, viewOf } from "../panes/windows";
import { useUnsaved } from "../closing";

declare global {
  interface Window { reviewVoice?: Dictation }
}

type Take = {
  id: string;
  phase: "starting" | "listening" | "finishing";
  stream?: MediaStream;
  audio?: AudioContext;
  node?: AudioWorkletNode;
  flush?: () => void;
  sent: Promise<void>;
};

function release(take: Take) {
  take.stream?.getTracks().forEach(track => track.stop());
  take.node?.disconnect();
  take.node?.port.close();
  if (take.audio?.state && take.audio.state !== "closed") void take.audio.close();
}

export function useDictation(enabled: boolean, insert: (words: string) => void) {
  const voice = window.reviewVoice;
  const current = useRef<Take | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState("");
  const [volume, setVolume] = useState(0);
  const active = !!status;
  const listening = current.current?.phase === "listening";
  // What was heard so far is only in the recognizer and the preview. Nothing was heard while it is still starting, which can be a long download.
  useUnsaved(active && current.current?.phase !== "starting");

  function cancel(take = current.current) {
    if (!take || take !== current.current) return;
    current.current = null;
    release(take);
    void voice?.cancel(take.id).catch(() => {});
    setStatus("");
    setPreview("");
    setVolume(0);
  }
  function fail(take: Take, message: string) {
    if (take !== current.current) return;
    cancel(take);
    setError(message);
  }

  useEffect(() => {
    if (!voice || !enabled) return;
    const off = voice.progress((id, label) => {
      if (id === current.current?.id) setStatus(label);
    });
    return () => { off(); cancel(); };
  }, [enabled, voice]);

  async function start() {
    if (!voice || !enabled || current.current) return;
    const take: Take = { id: crypto.randomUUID(), phase: "starting", sent: Promise.resolve() };
    current.current = take;
    setStatus("Preparing dictation…");
    setError("");
    try {
      await voice.start(take.id);
    } catch (e) {
      fail(take, /download|fetch|checksum|length|ENOSPC|network/i.test(String(e))
        ? "Couldn’t install English dictation. Check your connection and free up 733 MB, then retry."
        : "Couldn’t start the local speech engine. Try again.");
      return;
    }
    if (current.current !== take) return;
    try {
      setStatus("Waiting for microphone…");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
      take.stream = stream;
      if (current.current !== take) { release(take); return; }
      const audio = new AudioContext({ sampleRate: 16000 });
      take.audio = audio;
      await audio.audioWorklet.addModule("/assets/dictation.js");
      if (current.current !== take) return;
      const node = new AudioWorkletNode(audio, "dictation-frames", { numberOfOutputs: 0 });
      take.node = node;
      stream.getAudioTracks()[0]?.addEventListener("ended", () => fail(take, "Microphone disconnected."));
      node.onprocessorerror = () => fail(take, "Audio capture stopped. Try again.");
      node.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
        if (take !== current.current) return;
        if (data === null) { take.flush?.(); return; }
        let peak = 0;
        for (const sample of data) peak = Math.max(peak, Math.abs(sample));
        setVolume(Math.min(1, peak * 4));
        // The native worker accepts one operation at a time.
        take.sent = take.sent.then(async () => {
          if (take !== current.current) return;
          const words = await voice.feed(take.id, data);
          if (words && take === current.current) setPreview(words);
        }).catch(() => fail(take, "Dictation was interrupted. Try again."));
      };
      audio.createMediaStreamSource(stream).connect(node);
      await audio.resume();
      if (take !== current.current) return;
      take.phase = "listening";
      setStatus("Listening…");
    } catch (e) {
      fail(take, e instanceof DOMException && e.name === "NotAllowedError"
        ? "Allow microphone access for revdoc in System Settings, then retry."
        : "Couldn’t open the microphone. Check your audio input and retry.");
    }
  }

  async function finish() {
    const take = current.current;
    if (!voice || !take?.node || take.phase !== "listening") return;
    take.phase = "finishing";
    setStatus("Transcribing…");
    try {
      // Flush the last fraction of a second before stopping capture.
      await new Promise<void>(resolve => {
        const timer = window.setTimeout(resolve, 500);
        take.flush = () => { clearTimeout(timer); resolve(); };
        take.node!.port.postMessage("flush");
      });
      release(take);
      await take.sent;
      if (take !== current.current) return;
      const words = (await voice.finish(take.id)).trim();
      if (take !== current.current) return;
      cancel(take);
      if (words) insert(words);
      else setError("No speech detected. Try again.");
    } catch { fail(take, "Couldn’t transcribe the recording. Try again."); }
  }

  useEffect(() => {
    if (!voice || !enabled) return;
    function key(event: KeyboardEvent) {
      if (event.isComposing || event.repeat || event.defaultPrevented || viewOf(event.target as Node | null).document.querySelector('[role="dialog"]')) return;
      if (event.key === "Escape" && current.current) {
        event.preventDefault(); event.stopPropagation(); cancel();
      } else if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.code === "KeyD" && !event.altKey) {
        event.preventDefault(); event.stopPropagation();
        if (current.current) void finish();
        else void start();
      }
    }
    return listen("window", "keydown", key, true);
  });
  const label = listening ? "Finish dictation" : "Dictate";
  return {
    active,
    controls: voice && <>
      {active && <Button size="icon" variant="ghost" aria-label="Cancel dictation" onClick={() => cancel()}><X /></Button>}
      {(!active || listening) && <Hint side="top" label={label} shortcut={dictationShortcut}>
        <Button size="icon" variant={listening ? "accent" : "ghost"} disabled={!enabled} aria-label={label}
          onClick={() => listening ? void finish() : void start()}>{listening ? <Check /> : <Mic />}</Button>
      </Hint>}
    </>,
    feedback: active ? <div className="grid gap-1 px-1 py-2 text-sm">
      <div role="status" className="flex items-center gap-2 text-fg-muted">
        {listening ? <meter aria-label="Microphone level" className="w-16" value={volume} /> : <Spinner />}{status}
      </div>
      {preview && <p className="line-clamp-3 text-fg wrap-anywhere">{preview}</p>}
    </div> : error ? <div role="alert" className="flex items-center gap-1 p-1 text-xs text-danger">
      <span className="flex-1">{error}</span>
      <Button size="xs" onClick={() => void start()}>Retry</Button>
      <Button size="icon-xs" aria-label="Dismiss dictation error" onClick={() => setError("")}><X /></Button>
    </div> : null,
  };
}
