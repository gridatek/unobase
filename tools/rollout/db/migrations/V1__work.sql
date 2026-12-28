CREATE TABLE public.writes (n int PRIMARY KEY, worker text NOT NULL);
CREATE TABLE public.runs (job bigint NOT NULL, kind text NOT NULL, attempt int NOT NULL, worker text NOT NULL);
