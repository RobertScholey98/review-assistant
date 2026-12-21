import type { DatabaseSync } from "node:sqlite";
import { fail, ok, type ChainN, type ItemId, type Result, type ReviewId } from "../types";
import { fallbackTitle } from "./headings";
import type { RequestBook } from "./book";
import type { Cursor, Topic, TopicEvent, TopicPage, TopicQuery } from "./topics";

const size = 50;
const older = (at: string, id: string) => ({ older: { at, id } });
const before = (cursor?: Cursor) => ({ at: cursor?.at ?? "\uffff", last: cursor?.id ?? "" });
const label = (words: unknown) =>
  String(words ?? "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);

/** Private UI projection. Only bounded labels reach the list. Never select
 * provider logs, raw assignment data or the coordination detail payload. */
export class Inbox {
  readonly db: DatabaseSync;
  readonly parts: RequestBook;
  constructor(db: DatabaseSync, parts: RequestBook) {
    this.db = db;
    this.parts = parts;
  }

  query(id: ReviewId, input: TopicQuery): Result<TopicPage> {
    switch (input.kind) {
      case "list":
        return ok(this.list(id, input.search ?? "", input.before, input.focus, input.recent));
      case "history":
        return ok(this.history(id, input.chain, input.before));
      case "revision": {
        const { item, revision } = input;
        const row = this.db
          .prepare("SELECT content_json FROM item_revision WHERE review_id=? AND item_id=? AND n=?")
          .get(id, item, revision);
        if (!row) return fail("not_found", "This historical item is unavailable.");
        const { title, summary, files } = JSON.parse(String(row.content_json));
        const record = this.db
          .prepare("SELECT value_json FROM review_private WHERE review_id=? AND namespace='archivedMarks' AND name=?")
          .get(id, item + "/" + revision);
        const marks: import("../types").WorkspaceMark[] = JSON.parse(String(record?.value_json ?? "[]"));
        const decision = this.db
          .prepare(
            `SELECT json_extract(record_json,'$.approved') AS approved FROM review_decision WHERE review_id=?
          AND scope='item' AND subject=? AND json_extract(record_json,'$.revision')=? ORDER BY seq DESC LIMIT 1`,
          )
          .get(id, item, revision);
        return ok({
          kind: "revision",
          item,
          revision,
          title,
          summary,
          files,
          approved: !!decision?.approved,
          notes: marks.flatMap((m) =>
            m.kind === "note" ? [...new Set([m.value, ...(m.notes?.map((n) => n.text) ?? [])].filter(Boolean))] : [],
          ),
          parked: marks.some((m) => m.kind === "park" && m.value),
        });
      }
      case "rename": {
        const first = this.db.prepare("SELECT text FROM chain_entry WHERE review_id=? AND chain_n=? AND seq=1").get(id, input.chain);
        if (!first || (this.parts.heading(id, input.chain) ?? fallbackTitle(String(first.text))) !== input.expected)
          return fail("invalid_action", "The subject changed. Review its current name.");
        this.parts.title(id, input.chain, input.title, true);
        return ok({ kind: "rename" });
      }
    }
  }

  private list(
    id: ReviewId,
    search: string,
    cursor?: Cursor,
    focus?: ChainN,
    recent = false,
    only?: ChainN,
  ): Extract<TopicPage, { kind: "list" }> {
    const rows = this.db
      .prepare(
        `
      WITH counts AS (
        SELECT p.chain_n, count(*) AS total, sum(p.state='open') AS open,
          sum(p.state='open' AND e.round_n IS NULL AND s.batch IS NULL) AS pending,
          sum(p.state='open' AND (a.state IN ('queued','preparing','dispatching','working') OR s.batch IS NOT NULL AND e.round_n IS NULL)) AS working
        FROM request_part p JOIN chain_entry e USING(review_id,chain_n,seq)
        LEFT JOIN selected_entry s USING(review_id,chain_n,seq)
        LEFT JOIN coordination_request q USING(review_id,chain_n,seq)
        LEFT JOIN coordination_assignment a ON q.assignment_id=a.id
        WHERE p.review_id=:review AND p.state<>'superseded' AND (:only IS NULL OR p.chain_n=:only)
        GROUP BY p.chain_n),
      topics AS (
        SELECT c.n,k.open,k.total,
          CASE WHEN coalesce(k.open,0)=0 AND c.approved_at IS NOT NULL THEN 3
            WHEN k.working>0 THEN 1 WHEN k.open>0 AND k.pending=k.open THEN 2 ELSE 0 END AS category,
          c.item_id,c.item_gone_at,c.approved_at,c.quote,c.diff_json,h.heading,substr(e.text,1,500) AS words,
          (SELECT max(created_at) FROM chain_entry WHERE review_id=c.review_id AND chain_n=c.n) AS stamp,
          (SELECT max(seq) FROM chain_entry WHERE review_id=c.review_id AND chain_n=c.n) AS messages,
          (SELECT json_extract(content_json,'$.title') FROM item_revision r WHERE r.review_id=c.review_id
            AND r.item_id=c.item_id AND (c.item_gone_at IS NULL OR r.created_at<=c.item_gone_at) ORDER BY n DESC LIMIT 1) AS item_title
        FROM chain c JOIN chain_entry e ON e.review_id=c.review_id AND e.chain_n=c.n AND e.seq=1
        LEFT JOIN counts k ON k.chain_n=c.n
        LEFT JOIN topic_heading h ON h.review_id=c.review_id AND h.chain_n=c.n
        WHERE c.review_id=:review AND (:only IS NULL OR c.n=:only))
      SELECT *,CASE WHEN :recent THEN 0 ELSE category END AS priority FROM topics t
      WHERE (priority>:priority OR (priority=:priority AND (stamp<:at OR (stamp=:at AND n<CAST(:last AS INTEGER))))) AND
        (:search='' OR instr(lower(coalesce(heading,'')||' '||coalesce(item_id,'')||' '||coalesce(item_title,'')||' '||coalesce(quote,'')||' '||coalesce(diff_json,'')),:search)
          OR EXISTS(SELECT 1 FROM chain_entry WHERE review_id=:review AND chain_n=t.n AND instr(lower(text),:search))
          OR EXISTS(SELECT 1 FROM part_item l LEFT JOIN item i ON i.review_id=l.review_id AND i.id=l.item_id
             LEFT JOIN item_revision r ON r.review_id=l.review_id AND r.item_id=i.id AND r.n=i.revision
             WHERE l.review_id=:review AND l.key IN
               (SELECT key FROM request_part WHERE chain_n=t.n AND review_id=:review)
             AND instr(lower(l.item_id||' '||coalesce(json_extract(r.content_json,'$.title'),'')||' '||coalesce(json_extract(r.content_json,'$.files'),'')),:search)))
      ORDER BY priority,stamp DESC,n DESC LIMIT ${size + 1}`,
      )
      .all({
        review: id,
        search: search.trim().toLowerCase(),
        only: only ?? null,
        recent: Number(recent),
        priority: cursor?.priority ?? 0,
        ...before(cursor),
      });
    const topics = rows.slice(0, size).map((r): Topic => {
      const n = Number(r.n) as ChainN;
      const open = Number(r.open ?? 0),
        total = Number(r.total ?? 0);
      const path = r.diff_json && JSON.parse(String(r.diff_json)).file;
      const item = r.item_id as ItemId | null;
      const anchor = [item ? label(r.item_title) || item : "Review", path || label(r.quote), r.item_gone_at && "Removed"]
        .filter(Boolean)
        .join(" · ");
      return {
        chain: n,
        title: r.heading ? String(r.heading) : fallbackTitle(String(r.words)),
        anchor: label(anchor),
        item,
        gone: !!r.item_gone_at,
        at: String(r.stamp),
        messages: Number(r.messages),
        open,
        total,
        group: (["needs", "working", "pending", "resolved"] as const)[Number(r.category)]!,
      };
    });
    const last = topics.at(-1);
    // A deep link can point outside the first page. Keep it separate so the
    // signed-in reviewer sees the requested topic without changing pagination.
    const selected =
      focus && !cursor && !search && !topics.some((t) => t.chain === focus)
        ? this.list(id, "", undefined, undefined, recent, focus).topics[0]
        : undefined;
    return {
      kind: "list",
      topics,
      selected,
      ...(last && rows.length > size && { older: { at: last.at, id: String(last.chain), priority: Number(rows[size - 1]!.priority) } }),
    };
  }

  private history(id: ReviewId, chain: ChainN, cursor?: Cursor): TopicPage {
    const rows = this.db
      .prepare(
        `
      WITH events AS (
        SELECT e.created_at AS stamp,'1/'||printf('%010d',e.seq) AS id,e.seq,e.text,
          CASE WHEN e.who='user' THEN 'You' WHEN e.thread_n IS NULL THEN 'Private answer' ELSE 'Writer' END AS actor,
          s.reply_to AS reply,NULL AS part,NULL AS assignment,json_extract(s.source_json,'$.itemRevision') AS revision,
          json_extract(s.source_json,'$.about.item') AS item
        FROM chain_entry e LEFT JOIN entry_source s USING(review_id,chain_n,seq) WHERE e.review_id=:review AND e.chain_n=:chain
        UNION ALL
        SELECT v.at,'2/'||printf('%010d',v.id),NULL,v.action||coalesce(' · '||json_extract(v.detail_json,'$.reason'),''),v.actor,
          NULL,v.key,NULL,NULL,NULL FROM part_event v JOIN request_part p USING(review_id,key)
          WHERE p.review_id=:review AND p.chain_n=:chain AND v.action NOT IN ('created','migrated')
            AND (v.action NOT IN ('split','merge') OR json_extract(v.detail_json,'$.next') IS NOT NULL)
        UNION ALL
        SELECT at,'3/'||printf('%010d',seq),NULL,
          CASE WHEN kind='commit_observed' THEN 'Commit '||
            (SELECT group_concat(substr(value,1,10),', ') FROM json_each(detail_json,'$.commits'))||
            ' · trailer only · no writer report' ELSE kind END,
          'revdoc',NULL,NULL,assignment_id,NULL,NULL
          FROM coordination_event WHERE review_id=:review AND
          kind IN ('working','held','unknown','attention','done','cancelled','commit_observed','report_repaired','reply_ambiguous') AND
          (kind<>'commit_observed' OR json_extract(detail_json,'$.chain')=:chain) AND assignment_id IN (
            SELECT assignment_id FROM coordination_request WHERE review_id=:review AND chain_n=:chain)
        UNION ALL
        SELECT approved_at,'4/'||n,NULL,'Resolved the conversation','You',NULL,NULL,NULL,NULL,NULL
          FROM chain WHERE review_id=:review AND n=:chain AND approved_at IS NOT NULL)
      SELECT * FROM events WHERE stamp<:at OR (stamp=:at AND id<:last) ORDER BY stamp DESC,id DESC LIMIT ${size + 1}`,
      )
      .all({ review: id, chain, ...before(cursor) });
    const events = rows
      .slice(0, size)
      .map(
        (r): TopicEvent => ({
          at: String(r.stamp),
          id: String(r.id),
          actor: String(r.actor),
          text: r.seq ? String(r.text) : String(r.text).replaceAll("_", " "),
          ...((r.seq && { seq: Number(r.seq) }) || {}),
          ...((r.reply && { reply: String(r.reply) }) || {}),
          ...((r.part && { part: String(r.part) }) || {}),
          ...((r.assignment && { assignment: Number(r.assignment) }) || {}),
          ...((r.revision && { revision: Number(r.revision) }) || {}),
          ...((r.item && { item: r.item as ItemId }) || {}),
        }),
      )
      .reverse();
    return { kind: "history", events, ...(events.length && rows.length > size ? older(events[0]!.at, events[0]!.id) : {}) };
  }
}
