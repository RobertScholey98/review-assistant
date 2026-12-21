// Version 19. Delivery still belongs to the message. A part is an independent
// decision within it. Deleting that message removes its private history.
export const REQUEST_SCHEMA = `
CREATE TABLE IF NOT EXISTS entry_source(
  review_id TEXT NOT NULL, chain_n INTEGER NOT NULL, seq INTEGER NOT NULL,
  audience TEXT NOT NULL, source_json TEXT, reply_to TEXT,
  PRIMARY KEY(review_id,chain_n,seq),
  FOREIGN KEY(review_id,chain_n,seq) REFERENCES chain_entry ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS request_part(
  review_id TEXT NOT NULL, key TEXT NOT NULL, chain_n INTEGER NOT NULL, seq INTEGER NOT NULL, ordinal INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, state TEXT NOT NULL CHECK(state IN ('open','resolved','withdrawn','superseded')),
  label TEXT, fragment TEXT, origin TEXT NOT NULL, previous_json TEXT, created_at TEXT NOT NULL, at TEXT NOT NULL,
  PRIMARY KEY(review_id,key), UNIQUE(review_id,chain_n,seq,ordinal),
  FOREIGN KEY(review_id,chain_n,seq) REFERENCES chain_entry ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS part_state ON request_part(review_id,state,chain_n);
CREATE TABLE IF NOT EXISTS part_event(
  id INTEGER PRIMARY KEY, review_id TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL,
  action TEXT NOT NULL, actor TEXT NOT NULL, at TEXT NOT NULL, detail_json TEXT NOT NULL,
  UNIQUE(review_id,key,version), FOREIGN KEY(review_id,key) REFERENCES request_part ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS part_item(
  review_id TEXT NOT NULL, key TEXT NOT NULL, item_id TEXT NOT NULL, revision INTEGER,
  purpose TEXT NOT NULL, provenance TEXT NOT NULL, version INTEGER NOT NULL, active INTEGER NOT NULL,
  PRIMARY KEY(review_id,key,item_id,purpose,version), FOREIGN KEY(review_id,key) REFERENCES request_part ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS part_target ON part_item(review_id,item_id,active,purpose);
CREATE TABLE IF NOT EXISTS request_operation(
  review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE, operation TEXT NOT NULL, digest TEXT NOT NULL,
  receipt_json TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(review_id,operation)
);
CREATE TABLE IF NOT EXISTS accepted_send(
  id INTEGER PRIMARY KEY, review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE, operation TEXT NOT NULL,
  state TEXT NOT NULL, selection_json TEXT NOT NULL, policy_json TEXT NOT NULL,
  plan TEXT, job INTEGER, round_n INTEGER, problem TEXT, created_at TEXT NOT NULL, UNIQUE(review_id,operation)
);
CREATE INDEX IF NOT EXISTS send_queue ON accepted_send(review_id,state,id);
CREATE TABLE IF NOT EXISTS selected_entry(
  review_id TEXT NOT NULL, chain_n INTEGER NOT NULL, seq INTEGER NOT NULL, batch INTEGER NOT NULL REFERENCES accepted_send ON DELETE CASCADE,
  PRIMARY KEY(review_id,chain_n,seq), FOREIGN KEY(review_id,chain_n,seq) REFERENCES chain_entry ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS assignment_part(
  assignment INTEGER NOT NULL, review_id TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL, scope_json TEXT NOT NULL,
  PRIMARY KEY(assignment,key), FOREIGN KEY(review_id,key) REFERENCES request_part ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS writer_report(
  assignment INTEGER NOT NULL, attempt INTEGER NOT NULL, review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE,
  run TEXT NOT NULL, chain_n INTEGER NOT NULL, raw TEXT NOT NULL, errors_json TEXT NOT NULL, status TEXT NOT NULL, at TEXT NOT NULL,
  agent_json TEXT NOT NULL, head TEXT NOT NULL, job INTEGER, PRIMARY KEY(assignment,attempt)
);
CREATE TABLE IF NOT EXISTS part_attempt(
  assignment INTEGER NOT NULL, attempt INTEGER NOT NULL, review_id TEXT NOT NULL, key TEXT NOT NULL, version INTEGER NOT NULL,
  PRIMARY KEY(assignment,attempt,key), FOREIGN KEY(review_id,key) REFERENCES request_part ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS attempt_part ON part_attempt(review_id,key,assignment,attempt);
CREATE TABLE IF NOT EXISTS part_result(
  assignment INTEGER NOT NULL, attempt INTEGER NOT NULL, review_id TEXT NOT NULL, key TEXT NOT NULL, run TEXT NOT NULL,
  reply_seq INTEGER, reply_chain INTEGER, outcome TEXT NOT NULL, reason TEXT NOT NULL, commits_json TEXT NOT NULL, evidence_json TEXT NOT NULL,
  at TEXT NOT NULL, PRIMARY KEY(assignment,attempt,key),
  FOREIGN KEY(assignment,attempt,key) REFERENCES part_attempt ON DELETE CASCADE,
  FOREIGN KEY(review_id,key) REFERENCES request_part ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS result_part ON part_result(review_id,key,assignment,attempt);
CREATE TABLE IF NOT EXISTS assignment_dependency(
  assignment INTEGER NOT NULL, prerequisite INTEGER NOT NULL, review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE,
  before_chain INTEGER NOT NULL, before_seq INTEGER NOT NULL,
  PRIMARY KEY(assignment,prerequisite,before_chain,before_seq)
);
CREATE TABLE IF NOT EXISTS reader_job(
  id INTEGER PRIMARY KEY, review_id TEXT NOT NULL REFERENCES review ON DELETE CASCADE, role TEXT NOT NULL, contract INTEGER NOT NULL,
  digest TEXT NOT NULL, input_json TEXT NOT NULL, policy_json TEXT NOT NULL, state TEXT NOT NULL,
  result_json TEXT, problem TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(review_id,role,contract,digest)
);
CREATE INDEX IF NOT EXISTS reader_pending ON reader_job(state,review_id);
CREATE TABLE IF NOT EXISTS reader_attempt(
  job INTEGER REFERENCES reader_job ON DELETE CASCADE, n INTEGER NOT NULL, thread TEXT, run TEXT, state TEXT NOT NULL,
  errors_json TEXT, started_at TEXT NOT NULL, ended_at TEXT, PRIMARY KEY(job,n)
);
CREATE TABLE IF NOT EXISTS heading_task(
  review_id TEXT NOT NULL, chain_n INTEGER NOT NULL, job INTEGER NOT NULL REFERENCES reader_job ON DELETE CASCADE,
  PRIMARY KEY(review_id,chain_n), FOREIGN KEY(review_id,chain_n) REFERENCES chain ON DELETE CASCADE
);
CREATE TABLE IF NOT EXISTS topic_heading(
  review_id TEXT NOT NULL, chain_n INTEGER NOT NULL, heading TEXT NOT NULL, manual INTEGER NOT NULL,
  PRIMARY KEY(review_id,chain_n), FOREIGN KEY(review_id,chain_n) REFERENCES chain ON DELETE CASCADE
);

-- Earlier versions stored the effective grant. A separate writer settings
-- change proves an explicit review choice. Otherwise require current trust.
INSERT OR IGNORE INTO review_private(review_id,namespace,name,value_json)
SELECT a.review_id,'settings','inheritedWrite','true' FROM review_private a
WHERE a.namespace='settings' AND a.name='agent'
  AND CASE WHEN json_valid(a.value_json) THEN json_extract(a.value_json,'$.access')='write' ELSE 0 END
  AND NOT EXISTS(SELECT 1 FROM review_private v WHERE v.review_id=a.review_id AND v.namespace='settings' AND v.name='agentVersion');

-- The historical selection is only known for the first entry. Never infer a
-- later message's source from the current version of the original item.
INSERT OR IGNORE INTO entry_source
SELECT e.review_id,e.chain_n,e.seq,
  CASE WHEN e.kind='request' OR e.thread_n IS NOT NULL THEN 'writer' ELSE 'private' END,
  o.value_json,NULL
FROM chain_entry e LEFT JOIN review_private o ON o.review_id=e.review_id AND o.namespace='origin' AND o.name=CAST(e.chain_n AS TEXT) AND e.seq=1;

INSERT OR IGNORE INTO request_part(review_id,key,chain_n,seq,ordinal,state,origin,created_at,at)
SELECT e.review_id,e.chain_n||'.'||e.seq||'.1',e.chain_n,e.seq,1,
  CASE WHEN w.name IS NOT NULL THEN 'withdrawn'
       WHEN e.round_n IS NOT NULL AND c.approved_at IS NOT NULL AND
         (r.settled_at IS NOT NULL OR (d.name IS NULL AND (
           (q.outcome IN ('acknowledged','cancelled','superseded') AND EXISTS (
             SELECT 1 FROM coordination_assignment a WHERE a.id=q.assignment_id AND a.review_id=e.review_id
               AND a.state IN ('done','cancelled'))) OR
           (q.outcome IN ('changed','unchanged') AND q.recovered=0 AND q.reply_seq>e.seq AND
             EXISTS (SELECT 1 FROM chain_entry a WHERE a.review_id=e.review_id AND a.chain_n=e.chain_n
               AND a.seq=q.reply_seq AND a.kind='reply' AND a.thread_n IS NOT NULL) AND
             NOT EXISTS (SELECT 1 FROM coordination_request b WHERE b.review_id=q.review_id AND b.chain_n=q.chain_n
               AND b.reply_seq=q.reply_seq AND b.seq<>q.seq)) OR
           (q.seq IS NULL AND (SELECT count(*) FROM chain_entry b WHERE b.review_id=e.review_id AND b.chain_n=e.chain_n AND b.kind='request')=1
             AND EXISTS (SELECT 1 FROM chain_entry b WHERE b.review_id=e.review_id AND b.chain_n=e.chain_n AND b.seq>e.seq AND b.thread_n IS NOT NULL)))))
         THEN 'resolved' ELSE 'open' END,
  'legacy',e.created_at,coalesce(c.approved_at,e.created_at)
FROM chain_entry e JOIN chain c ON c.review_id=e.review_id AND c.n=e.chain_n
JOIN review r ON r.id=e.review_id
LEFT JOIN review_private w ON w.review_id=e.review_id AND w.namespace='withdrawal' AND w.name=e.chain_n||'/'||e.seq
LEFT JOIN review_private d ON d.review_id=e.review_id AND d.namespace='disposition' AND d.name=CAST(e.chain_n AS TEXT)
LEFT JOIN coordination_request q ON q.review_id=e.review_id AND q.chain_n=e.chain_n AND q.seq=e.seq
WHERE e.kind='request';

INSERT OR IGNORE INTO part_event(review_id,key,version,action,actor,at,detail_json)
SELECT review_id,key,1,'migrated','system',at,json_object('state',state) FROM request_part;
INSERT OR IGNORE INTO part_item
SELECT p.review_id,p.key,c.item_id,NULL,'target','legacy',1,c.item_gone_at IS NULL AND i.id IS NOT NULL
FROM request_part p JOIN chain c ON c.review_id=p.review_id AND c.n=p.chain_n
LEFT JOIN item i ON i.review_id=c.review_id AND i.id=c.item_id WHERE c.item_id IS NOT NULL AND p.origin='legacy';

CREATE TRIGGER IF NOT EXISTS immutable_entry BEFORE UPDATE OF review_id,chain_n,seq,who,kind,text,thread_n,created_at ON chain_entry
WHEN OLD.review_id IS NOT NEW.review_id OR OLD.chain_n IS NOT NEW.chain_n OR OLD.seq IS NOT NEW.seq OR OLD.who IS NOT NEW.who
  OR OLD.kind IS NOT NEW.kind OR OLD.text IS NOT NEW.text OR OLD.thread_n IS NOT NEW.thread_n OR OLD.created_at IS NOT NEW.created_at
BEGIN SELECT RAISE(ABORT,'Original conversation entries are immutable'); END;

CREATE TRIGGER IF NOT EXISTS record_source AFTER INSERT ON chain_entry BEGIN
  INSERT INTO entry_source VALUES (NEW.review_id,NEW.chain_n,NEW.seq,
    CASE WHEN NEW.kind='request' OR NEW.thread_n IS NOT NULL THEN 'writer' ELSE 'private' END,NULL,NULL);
END;
CREATE TRIGGER IF NOT EXISTS record_part AFTER INSERT ON chain_entry WHEN NEW.kind='request' BEGIN
  INSERT INTO request_part(review_id,key,chain_n,seq,ordinal,state,origin,created_at,at)
    VALUES(NEW.review_id,NEW.chain_n||'.'||NEW.seq||'.1',NEW.chain_n,NEW.seq,1,'open','message',NEW.created_at,NEW.created_at);
  INSERT INTO part_event(review_id,key,version,action,actor,at,detail_json)
    VALUES(NEW.review_id,NEW.chain_n||'.'||NEW.seq||'.1',1,'created','reviewer',NEW.created_at,'{}');
  INSERT INTO part_item
    SELECT c.review_id,NEW.chain_n||'.'||NEW.seq||'.1',c.item_id,i.revision,'target','origin',1,1
    FROM chain c JOIN item i ON i.review_id=c.review_id AND i.id=c.item_id
    WHERE c.review_id=NEW.review_id AND c.n=NEW.chain_n AND c.item_gone_at IS NULL;
END;
`;
