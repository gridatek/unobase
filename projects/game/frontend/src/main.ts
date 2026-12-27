import './styles.css';

import type { Tables } from '../../shared/types';
import { authClient, unobase } from './clients';

type Player = Tables<'players'>;
type Coin = { x: number; y: number };
type User = typeof authClient.$Infer.Session.user;

const find = <E extends HTMLElement>(selector: string) => document.querySelector<E>(selector)!;

/** The game is in the address: without one, a new game. */
const params = new URLSearchParams(location.search);
if (!params.get('game')) {
  params.set('game', crypto.randomUUID().slice(0, 8));
  history.replaceState(null, '', `?${params}`);
}
const game = params.get('game')!;

let user: User | null = null;
let coin: Coin | null = null;
/** By their ids: a guest who signs up stays the same player. */
let players = new Map<string, Player>();
/** What arrives while the game is being loaded: newer than what is loaded. */
let late = { players: new Map<string, Player>(), coin: null as Coin | null };

const channel = unobase.channel(`game:${game}`);
const me = () => [...players.values()].find((player) => player.user_id === user?.id);

channel.on('player', (player: Player) => {
  players.set(player.id, player);
  late.players.set(player.id, player);
  render();
});
channel.on('coin', (next: Coin) => {
  coin = late.coin = next;
  render();
});
channel.onMembers(render);
channel.onError(({ code }) => console.warn(code));

const loadError = 'Could not load the game. Reload the page to try again.';

// At first, after a login or a logout, and after a lost connection: the game as it is now.
channel.onJoined(async () => {
  const since = (late = { players: new Map(), coin: null });
  const result = await Promise.all([
    authClient.getSession(),
    unobase.rpc('players', { game }),
    unobase.rpc('game', { game }),
  ]).catch(() => null);
  if (late !== since) return; // joined again meanwhile
  const problem = find('#problem');
  if (!result || result[0].error) {
    problem.textContent = loadError;
    return;
  }
  if (problem.textContent === loadError) problem.textContent = '';
  const [session, loaded, [found]] = result;
  user = session.data?.user ?? null;
  players = new Map([...loaded.map((player) => [player.id, player] as const), ...late.players]);
  coin = late.coin ?? (found ? { x: found.coin_x, y: found.coin_y } : null);
  if (me()) channel.track();
  render();
});

function render(): void {
  const player = me();
  const here = new Set(channel.members.map((member) => member.user));
  const others = [...players.values()].filter((other) => other !== player && here.has(other.user_id));
  find('#board').replaceChildren(
    ...(coin ? [piece('coin', coin, 'Coin')] : []),
    ...others.map((other) => piece('player', other, other.name)),
    ...(player ? [piece('player', player, player.name, 'me')] : []), // the last: above the others
  );
  find('#scores').replaceChildren(
    ...[...players.values()]
      .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
      .map(({ name, score }) => {
        const item = document.createElement('li');
        const who = document.createElement('span');
        who.textContent = name;
        item.append(who, ` ${score}`);
        return item;
      }),
  );

  find('#status').textContent = player ? `You play as ${player.name}.` : 'You are watching.';
  find('#play').hidden = !!player;
  find('#arrows').hidden = !player;
  const account = user && !user.isAnonymous ? user : null;
  find('#login').hidden = !!account;
  find('#logged-in').hidden = !account;
  find('#account').textContent = account?.email ?? '';
}

function piece(kind: 'coin' | 'player', { x, y }: Coin | Player, title: string, more = ''): HTMLElement {
  const element = document.createElement('div');
  element.className = `${kind} ${more}`;
  element.title = title;
  element.style.gridArea = `${y + 1} / ${x + 1}`;
  Object.assign(element.dataset, { testid: kind, x, y, cell: `${x},${y}` });
  element.textContent = kind === 'player' ? title.slice(0, 1).toUpperCase() : '';
  return element;
}

/** Runs what a form or a button asks, and says what went wrong. */
async function run(work: () => Promise<{ error: { message?: string } | null }>): Promise<void> {
  find('#problem').textContent = '';
  try {
    const answer = await work();
    if (answer.error) find('#problem').textContent = answer.error.message ?? 'It failed: try again';
  } catch (e) {
    find('#problem').textContent = (e as Error).message;
  }
}

find<HTMLFormElement>('#play').addEventListener('submit', (event) => {
  event.preventDefault();
  const name = String(new FormData(event.target as HTMLFormElement).get('name'));
  void run(async () => {
    const { error } = user ? { error: null } : await authClient.signIn.anonymous();
    if (error) return { error };
    await unobase.rpc('play', { game, name });
    channel.track(); // shows me to the others
    return { error: null };
  });
});

const move = (direction: string) => channel.send('move', { direction });
document.addEventListener('keydown', (event) => {
  if (!me() || !event.key.startsWith('Arrow') || event.target instanceof HTMLInputElement) return;
  event.preventDefault();
  move(event.key.slice('Arrow'.length).toLowerCase());
});
find('#arrows').addEventListener('click', ({ target }) => {
  if (target instanceof HTMLButtonElement) move(target.value);
});

find<HTMLFormElement>('#login form').addEventListener('submit', (event) => {
  event.preventDefault();
  const form = new FormData(event.target as HTMLFormElement);
  const login = { email: String(form.get('email')), password: String(form.get('password')) };
  void run(() =>
    (event.submitter as HTMLButtonElement).value === 'sign-up'
      ? authClient.signUp.email({ ...login, name: me()?.name ?? '' })
      : authClient.signIn.email(login),
  );
});
find('#log-out').addEventListener('click', () => {
  channel.untrack();
  void run(() => authClient.signOut());
});
