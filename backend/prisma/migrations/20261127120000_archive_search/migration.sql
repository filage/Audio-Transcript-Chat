CREATE VIRTUAL TABLE "TranscriptSearch" USING fts5(
  audio_id UNINDEXED,
  segment_index UNINDEXED,
  body,
  tokenize = 'unicode61'
);

INSERT INTO "TranscriptSearch"(audio_id, segment_index, body)
SELECT t.audioId, s.key, replace(replace(json_extract(s.value, '$.text'), 'ё', 'е'), 'Ё', 'Е')
FROM "Transcript" t, json_each(t.segments) s
WHERE json_type(s.value, '$.text') = 'text';

CREATE TRIGGER "TranscriptSearch_insert" AFTER INSERT ON "Transcript"
BEGIN
  INSERT INTO "TranscriptSearch"(audio_id, segment_index, body)
  SELECT new.audioId, s.key, replace(replace(json_extract(s.value, '$.text'), 'ё', 'е'), 'Ё', 'Е')
  FROM json_each(new.segments) s WHERE json_type(s.value, '$.text') = 'text';
END;

CREATE TRIGGER "TranscriptSearch_update" AFTER UPDATE OF segments ON "Transcript"
WHEN old.segments <> new.segments
BEGIN
  DELETE FROM "TranscriptSearch" WHERE audio_id = old.audioId;
  INSERT INTO "TranscriptSearch"(audio_id, segment_index, body)
  SELECT new.audioId, s.key, replace(replace(json_extract(s.value, '$.text'), 'ё', 'е'), 'Ё', 'Е')
  FROM json_each(new.segments) s WHERE json_type(s.value, '$.text') = 'text';
END;

CREATE TRIGGER "TranscriptSearch_delete" AFTER DELETE ON "Transcript"
BEGIN
  DELETE FROM "TranscriptSearch" WHERE audio_id = old.audioId;
END;
