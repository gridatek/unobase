alter table "ub"."users" add column "username" text;

create unique index "users_username_uidx" on "ub"."users" ("username");
