-- A message may have a file: a private one, that the ticket's customer and the agents open (backend/src/buckets.ts).
ALTER TABLE public.messages
    ADD COLUMN file_id   uuid REFERENCES ub.files (id) ON DELETE SET NULL,
    ADD COLUMN file_name text,
    ADD CONSTRAINT messages_file_name_check CHECK (file_id IS NULL OR coalesce(trim(file_name), '') <> '');

CREATE INDEX messages_file_id_idx ON public.messages (file_id);

DROP FUNCTION IF EXISTS fn.reply(uuid, text);
