import { useState } from "react";
import type { TopicPage } from "../../core/requests/topics";
import type { ItemId, ReviewId } from "../../core/types";
import type { Api } from "../api";

export function RevisionLink({ api, review, item, revision }: { api: Api; review: ReviewId; item: ItemId; revision: number }) {
  const [record, set] = useState<Extract<TopicPage, { kind: "revision" }>>();
  const [error, fail] = useState(false);
  async function read() {
    if (record) return;
    fail(false);
    try {
      const result = await api.topics(review, { kind: "revision", item, revision });
      if (result.ok && result.data.kind === "revision") set(result.data);
      else fail(true);
    } catch {
      fail(true);
    }
  }
  return (
    <details
      className="text-xs text-fg-muted"
      onToggle={(e) => {
        if (e.currentTarget.open) void read();
      }}
    >
      <summary className="cursor-pointer">
        {item} · Revision {revision}
      </summary>
      {error ? (
        <p role="alert">This historical version is unavailable.</p>
      ) : record ? (
        <div className="grid gap-1 border-l border-border pl-2 text-sm">
          <strong>{record.title}</strong>
          <p className="whitespace-pre-wrap">{record.summary}</p>
          <p className="font-mono text-xs">{record.files.join(", ")}</p>
          {record.approved && <p>Approved at this revision</p>}
          {record.parked && <p>Parked when removed</p>}
          {record.notes.map((note, index) => (
            <p key={index} className="whitespace-pre-wrap">
              Private note · {note}
            </p>
          ))}
        </div>
      ) : (
        <p>Loading revision…</p>
      )}
    </details>
  );
}
