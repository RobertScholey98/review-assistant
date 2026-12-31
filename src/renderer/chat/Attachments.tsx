import { FileText, Paperclip, X } from "lucide-react";
import { useEffect, useRef, useState, type DragEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogBody, DialogContent, DialogHeader } from "@/components/ui/dialog";
import { Hint } from "@/components/ui/tooltip";
import { Spinner } from "@/components/ui/spinner";
import { Truncate } from "@/components/ui/truncate";
import { CHAT_BYTES, CHAT_FILES, CHAT_IMAGE_BYTES, isChatImage, type ChatFile } from "../../core/learning/chat";
import type { ItemId, ReviewId } from "../../core/types";
import type { Api } from "../api";
import { finishing } from "../closing";
import type { ReviewMemory } from "../navigation/storage";

function Attachment({ api, id, file, remove }: {
  api: Api; id: ReviewId; file: ChatFile; remove?: (file: ChatFile) => void;
}) {
  const [url, setUrl] = useState("");
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (file.type !== "image" || !isChatImage(file.mimeType)) return;
    let alive = true;
    void api.chatFile(id, file.id).then(result => {
      if (alive && result.ok) setUrl("data:" + file.mimeType + ";base64," + result.data);
    }).catch(() => {});
    return () => { alive = false; };
  }, [api, id, file.id, file.type, file.mimeType]);
  const size = file.sizeBytes < 1048576 ? Math.ceil(file.sizeBytes / 1024) + " KB" : (file.sizeBytes / 1048576).toFixed(1) + " MB";
  return <div className="relative flex max-w-full min-w-0 items-center gap-2 rounded-lg border border-border bg-canvas p-1.5">
    {url ? <Dialog open={open} onOpenChange={setOpen}>
      <button type="button" aria-label={"Preview " + file.name} onClick={() => setOpen(true)} className="shrink-0 rounded-md">
        <img className="size-12 rounded-md object-cover" src={url} alt={file.name} />
      </button>
      <DialogContent>
        <DialogHeader heading={<Truncate>{file.name}</Truncate>} />
        <DialogBody><img className="mx-auto max-h-full max-w-full object-contain" src={url} alt={file.name} /></DialogBody>
      </DialogContent>
    </Dialog> : <FileText className="ml-1 size-4 shrink-0 text-fg-muted" />}
    {!url && <div className="grid min-w-0 gap-0.5 pr-1 text-xs">
      <Truncate className="max-w-menu font-medium">{file.name}</Truncate>
      <span className="text-fg-muted">{size}</span>
    </div>}
    {remove && <span className={url ? "absolute top-0 right-0 rounded-full bg-card" : ""}>
      <Button size="icon-xs" variant="ghost" aria-label={"Remove " + file.name} onClick={() => remove(file)}><X /></Button>
    </span>}
  </div>;
}

export function Attachments({ api, id, files, remove }: {
  api: Api; id: ReviewId; files?: ChatFile[]; remove?: (file: ChatFile) => void;
}) {
  if (!files?.length) return null;
  return <div data-chat-files className="mb-2 flex max-h-menu min-w-0 flex-wrap items-center gap-2 overflow-auto whitespace-normal">
    {files.map(file => <Attachment key={file.id} api={api} id={id} file={file} remove={remove} />)}
  </div>;
}

export function useChatFiles(api: Api, memory: ReviewMemory, item: ItemId | null, enabled: boolean, error: (message: string) => void) {
  const key = "chatFiles/" + JSON.stringify(item);
  const input = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<ChatFile[]>(() => {
    const saved = memory.fields[key];
    return Array.isArray(saved) ? saved.filter(f => f && typeof f.id === "string" && typeof f.name === "string" && typeof f.sizeBytes === "number") : [];
  });
  const [loading, setLoading] = useState(false);
  const [drag, setDrag] = useState(false);
  const reading = useRef(false);
  function update(next: ChatFile[]) {
    setFiles(next);
    memory.patch({ [key]: next });
  }
  async function add(list: FileList) {
    const additions = Array.from(list);
    if (!enabled || reading.current || !additions.length) return;
    if (additions.length + files.length > CHAT_FILES ||
        additions.reduce((n, f) => n + f.size, 0) + files.reduce((n, f) => n + f.sizeBytes, 0) > CHAT_BYTES) {
      error("Attach up to 8 files totalling 32 MB.");
      return;
    }
    reading.current = true;
    setLoading(true);
    error("");
    const next = files.slice();
    const failures: string[] = [];
    const attach = async () => {
      try {
        for (const file of additions) {
          const mimeType = file.type || "application/octet-stream";
          const image = isChatImage(mimeType);
          if (!file.size) { failures.push(file.name + " is empty."); continue; }
          if (image && file.size > CHAT_IMAGE_BYTES) { failures.push(file.name + " exceeds 10 MB."); continue; }
          const meta: ChatFile = { id: crypto.randomUUID(), name: file.name, mimeType, type: image ? "image" : "file", sizeBytes: file.size };
          try {
            const data = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onload = () => resolve(String(reader.result).split(",")[1]!);
              reader.onerror = reject;
              reader.readAsDataURL(file);
            });
            const stored = await api.chat(memory.id, { kind: "attach", item, file: { ...meta, data } });
            if (!stored.ok) { failures.push(file.name + " could not be attached."); continue; }
            next.push(meta);
            update(next.slice());
          } catch { failures.push("Couldn’t read " + file.name + "."); }
        }
        if (failures.length) error(failures.join(" "));
        return failures.length === 0;
      } finally {
        reading.current = false;
        setLoading(false);
      }
    };
    // Held from the drop to the last file. Each is read and then sent, and a close between two would find nothing on its way.
    await finishing(attach(), Boolean);
  }
  function remove(file: ChatFile) {
    if (!enabled || reading.current) return;
    update(files.filter(f => f.id !== file.id));
    void finishing(api.chat(memory.id, { kind: "detach", item, id: file.id }), result => result.ok).then(result => {
      if (!result.ok) error(result.error.message);
    }).catch(() => error("Removed from the draft. Couldn’t delete the local copy."));
  }
  return {
    files, loading, add, remove, clear: () => update([]),
    drop: {
      onDragOver(e: DragEvent) {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = enabled && !loading ? "copy" : "none";
        setDrag(enabled && !loading);
      },
      onDragLeave(e: DragEvent) {
        if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDrag(false);
      },
      onDrop(e: DragEvent) {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDrag(false);
        void add(e.dataTransfer.files);
      },
    },
    overlay: drag && <div className="pointer-events-none absolute inset-2 z-raised grid place-items-center rounded-xl border border-dashed border-accent bg-card/95 text-sm font-medium text-fg">Drop files into this chat</div>,
    button: <>
      <input ref={input} hidden type="file" multiple aria-label="Chat files" onChange={e => {
        if (e.currentTarget.files) void add(e.currentTarget.files);
        e.currentTarget.value = "";
      }} />
      <Hint side="top" label="Attach files · 8 files, 32 MB total">
        <Button size="icon" variant="ghost" disabled={!enabled || loading} aria-label="Attach files" onClick={() => input.current?.click()}>
          {loading ? <Spinner /> : <Paperclip />}
        </Button>
      </Hint>
    </>,
  };
}
