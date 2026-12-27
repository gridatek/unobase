CREATE TABLE public.games (
    id     text    PRIMARY KEY CHECK (id ~ '^[a-z0-9-]{1,40}$'),
    coin_x integer NOT NULL CHECK (coin_x BETWEEN 0 AND 9),
    coin_y integer NOT NULL CHECK (coin_y BETWEEN 0 AND 9)
);

CREATE TABLE public.players (
    id      uuid    PRIMARY KEY DEFAULT gen_random_uuid(),
    game_id text    NOT NULL REFERENCES public.games (id) ON DELETE CASCADE,
    user_id uuid    NOT NULL REFERENCES ub.users (id) ON DELETE CASCADE,
    name    text    NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 20),
    x       integer NOT NULL CHECK (x BETWEEN 0 AND 9),
    y       integer NOT NULL CHECK (y BETWEEN 0 AND 9),
    score   integer NOT NULL DEFAULT 0,
    UNIQUE (game_id, user_id)
);

CREATE INDEX players_user_id_idx ON public.players (user_id);

ALTER TABLE public.games ENABLE ROW LEVEL SECURITY;
CREATE POLICY anyone_reads ON public.games FOR SELECT USING (true);
CREATE POLICY users_create ON public.games FOR INSERT WITH CHECK (ub.is_authenticated());
CREATE POLICY users_move_the_coin ON public.games FOR UPDATE USING (ub.is_authenticated());

ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
CREATE POLICY anyone_reads ON public.players FOR SELECT USING (true);
CREATE POLICY own_player ON public.players
    USING (user_id = ub.user_id())
    WITH CHECK (user_id = ub.user_id());
