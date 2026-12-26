ALTER TABLE ub.users ADD COLUMN is_anonymous boolean DEFAULT false;

CREATE POLICY backend_players ON public.players USING (NOT ub.is_authenticated() AND NOT ub.is_anonymous());
