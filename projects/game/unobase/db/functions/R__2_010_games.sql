-- A game: its board has 10 columns (x) and 10 rows (y), counted from 0. Moves are the backend's (backend/src/game.ts).

-- Exposed at POST /api/rpc/play
CREATE OR REPLACE FUNCTION fn.play(game text, name text)
RETURNS public.players
LANGUAGE plpgsql
AS $$
DECLARE
    player public.players;
BEGIN
    INSERT INTO public.games (id, coin_x, coin_y) VALUES (game, random(0, 9), random(0, 9)) ON CONFLICT DO NOTHING;
    IF FOUND THEN
        -- For those who opened the game before anyone played.
        PERFORM ub.broadcast('game:' || game, 'coin', jsonb_build_object('x', g.coin_x, 'y', g.coin_y))
        FROM public.games g WHERE g.id = game;
    END IF;
    INSERT INTO public.players (game_id, user_id, name, x, y)
    VALUES (game, ub.user_id(), trim(play.name), random(0, 9), random(0, 9))
    ON CONFLICT (game_id, user_id) DO UPDATE SET name = EXCLUDED.name
    RETURNING * INTO player;
    PERFORM ub.broadcast('game:' || game, 'player', to_jsonb(player));
    RETURN player;
END
$$;

COMMENT ON FUNCTION fn.play(text, text) IS 'I play in this game, which is made if there is none. Again: my new name.';

-- Exposed at POST /api/rpc/game
CREATE OR REPLACE FUNCTION fn.game(game text)
RETURNS SETOF public.games
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.games g WHERE g.id = game
$$;

COMMENT ON FUNCTION fn.game(text) IS E'A game and its coin; none until someone plays.\n@public';

-- Exposed at POST /api/rpc/players
CREATE OR REPLACE FUNCTION fn.players(game text)
RETURNS SETOF public.players
LANGUAGE sql
STABLE
AS $$
    SELECT * FROM public.players p WHERE p.game_id = game ORDER BY p.score DESC, p.name
$$;

COMMENT ON FUNCTION fn.players(text) IS E'The players of a game, the best first.\n@public';
