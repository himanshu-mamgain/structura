import { shortNumber } from '../learn/numbers'
import type { Trace } from '@structura/shared'
import { defaultTrace, json, type Simulator } from './simulator'
import type { StaticTopic } from './types'

// Written from scratch from public Redis documentation (sorted sets, ZADD GT, ZREVRANK).

interface Player {
  id: string
  best: number
  total: number
  /** Order in which the player reached their current score: lower is earlier. */
  since: number
}

/** Hand-written example data: ten players on the season board. */
const PLAYERS: Record<string, Player> = {
  Aarav: { id: 'p_1042', best: 9800, total: 61200, since: 3 },
  Mei: { id: 'p_2217', best: 9650, total: 118400, since: 9 },
  Lucas: { id: 'p_0381', best: 9420, total: 87300, since: 5 },
  Sofia: { id: 'p_5530', best: 9100, total: 140250, since: 2 },
  Kenji: { id: 'p_7714', best: 8800, total: 52900, since: 8 },
  Zara: { id: 'p_3095', best: 8450, total: 99800, since: 1 },
  Noah: { id: 'p_6128', best: 8100, total: 73450, since: 7 },
  Priya: { id: 'p_4471', best: 7900, total: 125600, since: 4 },
  Omar: { id: 'p_9203', best: 7350, total: 44100, since: 6 },
  Ines: { id: 'p_1856', best: 6900, total: 38700, since: 10 },
}

const BOARD_SIZES: Record<string, number> = { '1 million players': 1e6, '10 million players': 1e7, '100 million players': 1e8 }
const fmt = (n: number) => shortNumber(n)

type Mode = 'Best single match' | 'Total points this season'
const scoreOf = (p: Player, mode: Mode) => (mode === 'Best single match' ? p.best : p.total)

/** Highest score first; whoever reached the score first stays ahead (the tie rule). */
function ranked(mode: Mode, changes: Record<string, number> = {}) {
  return Object.entries(PLAYERS)
    .map(([name, p]) => ({ name, id: p.id, score: changes[name] ?? scoreOf(p, mode), since: changes[name] === undefined ? p.since : 99 }))
    .sort((a, b) => b.score - a.score || a.since - b.since)
}

const table = (rows: ReturnType<typeof ranked>, from = 0, to = rows.length) =>
  rows
    .slice(from, to)
    .map((r, i) => `${String(from + i + 1).padStart(2)}. ${r.name.padEnd(6)} ${fmt(r.score).padStart(7)}  (${r.id})`)
    .join('\n')

const simulator: Simulator = {
  fields: [
    { id: 'player', label: 'Player', options: Object.keys(PLAYERS) },
    { id: 'score', label: 'Points from the match just played', options: ['350', '4200', '9900'] },
    { id: 'mode', label: 'The board ranks by', options: ['Best single match', 'Total points this season'] },
    { id: 'size', label: 'Players on the board', options: Object.keys(BOARD_SIZES) },
    { id: 'action', label: 'What happens', options: ['Finish a match', 'Show the top 5 and my rank', 'A new season starts'] },
  ],
  defaults: { player: 'Priya', score: '9900', mode: 'Best single match', size: '10 million players', action: 'Finish a match' },
  run({ player, score, mode, size, action }) {
    const name = PLAYERS[player] ? player : 'Priya'
    const p = PLAYERS[name]
    const m: Mode = mode === 'Total points this season' ? mode : 'Best single match'
    const pts = Math.max(1, Number.parseInt(score, 10) || 1)
    const n = BOARD_SIZES[size] ?? 1e7
    const steps = Math.ceil(Math.log2(n))
    const before = ranked(m)
    const rankBefore = before.findIndex((r) => r.name === name) + 1
    const oldScore = scoreOf(p, m)
    const newScore = m === 'Best single match' ? Math.max(oldScore, pts) : oldScore + pts
    const changed = newScore !== oldScore
    const after = ranked(m, { [name]: newScore })
    const rankAfter = after.findIndex((r) => r.name === name) + 1
    const key = 'lb:global:2026-11'
    const steps_: Trace['steps'] = []

    if (action === 'Finish a match') {
      steps_.push(
        { text: `${name} finishes a match with ${fmt(pts)} points. The Game Server, not the phone, works out the score: a player's own app can be edited to lie.`, nodes: ['Player (Game Client)', 'Game Server'], data: `match m_88f1c2 ended\n${json({ player: p.id, points: pts })}` },
        { text: 'The Game Server sends the result to the Score Service. It checks that the match id was not seen before, so a retry cannot count the same match twice.', nodes: ['Game Server', 'Score Service'], data: `POST /v1/scores\nIdempotency-Key: m_88f1c2\n${json({ player_id: p.id, points: pts })}` },
        { text: 'The Score Service saves the match in the Scores Database. This table is the permanent record: if the board is ever lost, it can be rebuilt from here.', nodes: ['Score Service', 'Scores Database'], data: `INSERT INTO scores (match_id, player_id, points, created_at)\nVALUES ('m_88f1c2', '${p.id}', ${pts}, now());` },
        { text: 'It then puts the same result on the Score Queue and answers right away. The game does not wait for the board to change.', nodes: ['Score Service', 'Score Queue'], data: `topic: score-events\n${json({ match_id: 'm_88f1c2', player_id: p.id, points: pts })}` },
        m === 'Best single match'
          ? { text: changed ? `The Rank Updater applies the event with ZADD … GT: set the score only if the new one is greater. ${fmt(pts)} beats ${fmt(oldScore)}, so ${name}'s score is replaced.` : `The Rank Updater applies the event with ZADD … GT: set the score only if the new one is greater. ${fmt(pts)} is not above ${fmt(oldScore)}, so nothing changes. A bad match never lowers a best score.`, nodes: ['Rank Updater', 'Leaderboard (Redis Sorted Set)'], data: `ZADD ${key} GT ${pts} ${p.id}\n→ ${changed ? `score ${fmt(oldScore)} → ${fmt(newScore)}` : `score stays ${fmt(oldScore)}`}` }
          : { text: `The Rank Updater applies the event with ZINCRBY: add the points to the score already there. ${name} goes from ${fmt(oldScore)} to ${fmt(newScore)}.`, nodes: ['Rank Updater', 'Leaderboard (Redis Sorted Set)'], data: `ZINCRBY ${key} ${pts} ${p.id}\n→ ${newScore}` },
        { text: `Redis keeps members in a skip list sorted by score, so finding the new place takes about log2(${fmt(n)}) ≈ ${steps} steps, not a scan of ${fmt(n)} players. ${rankAfter === rankBefore ? `${name} stays at rank ${rankAfter}.` : `${name} moves from rank ${rankBefore} to rank ${rankAfter}.`}`, nodes: ['Leaderboard (Redis Sorted Set)'], data: table(after, Math.max(0, rankAfter - 3), Math.min(10, rankAfter + 2)) },
      )
      return { input: `${name} scores ${fmt(pts)}, board ranks by ${m.toLowerCase()}, ${size}`, steps: steps_ }
    }

    if (action === 'Show the top 5 and my rank') {
      steps_.push(
        { text: `${name} opens the leaderboard. The Game Client asks the Leaderboard API for the top 5 and for ${name}'s own rank.`, nodes: ['Player (Game Client)', 'Leaderboard API'], data: `GET /v1/leaderboards/global?top=5&me=${p.id}` },
        { text: `The Leaderboard API asks the Redis sorted set for the top 5. The set is already in order, so this reads the first 5 entries: about log2(${fmt(n)}) ≈ ${steps} steps to find the start, plus 5.`, nodes: ['Leaderboard API', 'Leaderboard (Redis Sorted Set)'], data: `ZREVRANGE ${key} 0 4 WITHSCORES\n${table(before, 0, 5)}` },
        { text: `For ${name}'s own rank it asks ZREVRANK, which also takes about ${steps} steps. Redis counts ranks from 0, so the API adds 1. ${name} is ${rankBefore <= 5 ? 'already in the top 5.' : `outside the top 5, so it also reads two players above and below.`}`, nodes: ['Leaderboard API', 'Leaderboard (Redis Sorted Set)'], data: `ZREVRANK ${key} ${p.id}\n→ ${rankBefore - 1}  (rank ${rankBefore})` },
        { text: 'Redis holds only ids and scores. The Leaderboard API gets the names and avatars for those few ids from the Player Profile Database in one query.', nodes: ['Leaderboard API', 'Player Profile Database'], data: `SELECT player_id, name FROM players\nWHERE player_id IN (${before.slice(0, 5).map((r) => `'${r.id}'`).join(', ')});` },
        { text: `The Game Client shows the list. ${name} is rank ${rankBefore} of ${fmt(n)}, and the board is only as old as the last score the Rank Updater applied, usually under a second.`, nodes: ['Leaderboard API', 'Player (Game Client)'], data: `${table(before, 0, 5)}\n…\n${rankBefore > 5 ? table(before, Math.max(5, rankBefore - 2), Math.min(10, rankBefore + 1)) : '(you are in the top 5)'}` },
      )
      return { input: `${name} opens the board (${m.toLowerCase()}, ${size})`, steps: steps_ }
    }

    const winners = before.slice(0, 3)
    steps_.push(
      { text: 'It is midnight UTC on 1 December. The Season Reset Job wakes up. One job runs this, so two copies cannot reset the board twice.', nodes: ['Season Reset Job'], data: 'cron: 0 0 1 * *  (UTC)\nseason ending: 2026-11, starting: 2026-12' },
      { text: 'It reads the final top 3 from the old sorted set. These players get the season prizes.', nodes: ['Season Reset Job', 'Leaderboard (Redis Sorted Set)'], data: `ZREVRANGE ${key} 0 2 WITHSCORES\n${table(winners)}` },
      { text: 'It writes the final standings to the Scores Database, so the Hall of Fame survives after the Redis key is gone.', nodes: ['Season Reset Job', 'Scores Database'], data: `INSERT INTO season_results (season, player_id, final_rank, final_score)\nVALUES ${winners.map((r, i) => `('2026-11', '${r.id}', ${i + 1}, ${r.score})`).join(',\n       ')}, …;` },
      { text: `The Rank Updater and the Leaderboard API switch to the new key lb:global:2026-12. A sorted set is created by its first write, so the new board starts empty at no cost. The old key keeps its ${fmt(n)} players for 30 days, then expires.`, nodes: ['Leaderboard (Redis Sorted Set)', 'Leaderboard API'], data: `EXPIRE ${key} 2592000\n(next ZADD lb:global:2026-12 … creates the new set)` },
    )
    return { input: `Season rolls over (${size})`, steps: steps_ }
  },
}

export const leaderboard: StaticTopic = {
  difficulty: 'Intermediate',
  kind: 'static',
  id: 'leaderboard',
  title: 'Real-time Leaderboard',
  blurb: 'Redis sorted sets, a queue for scores, and top-N and "my rank" in milliseconds',
  guides: ['how-can-redis-be-used', 'the-ultimate-redis-101', 'why-is-redis-so-fast', 'primer-design-amazons-sales-ranking-by-category-feature', 'primer-cache'],
  takeaways: [
    'A leaderboard asks two questions all day: who is in the top N, and what is my rank. A sorted set answers both without scanning.',
    'Redis keeps members ordered by score in a skip list, so adding a score or finding a rank costs about log2(N) steps.',
    'The game server decides the score, not the phone, and the Scores Database stays the source of truth.',
    'Pick the score rule on purpose: ZADD GT keeps a best score, ZINCRBY keeps a running total.',
    'Reset by season with a new key, not by deleting millions of members.',
    'One Redis node holds tens of millions of players; past that, shard by score range so rank stays cheap to compute.',
  ],
  architecture: {
    replace: false,
    direction: 'right',
    groups: [
      { id: 'play', label: 'Game' },
      { id: 'rank', label: 'Ranking' },
      { id: 'data', label: 'Storage' },
    ],
    nodes: [
      { id: 'client', label: 'Player (Game Client)', shape: 'ellipse', color: 'blue', group: null },
      { id: 'game', label: 'Game Server', shape: 'rectangle', color: 'violet', group: 'play' },
      { id: 'score', label: 'Score Service', shape: 'rectangle', color: 'violet', group: 'play' },
      { id: 'queue', label: 'Score Queue', shape: 'rectangle', color: 'yellow', group: 'rank' },
      { id: 'updater', label: 'Rank Updater', shape: 'rectangle', color: 'orange', group: 'rank' },
      { id: 'api', label: 'Leaderboard API', shape: 'rectangle', color: 'violet', group: 'rank' },
      { id: 'reset', label: 'Season Reset Job', shape: 'rectangle', color: 'orange', group: 'rank' },
      { id: 'redis', label: 'Leaderboard (Redis Sorted Set)', shape: 'rectangle', color: 'red', group: 'data' },
      { id: 'scores', label: 'Scores Database', shape: 'rectangle', color: 'green', group: 'data' },
      { id: 'profiles', label: 'Player Profile Database', shape: 'rectangle', color: 'green', group: 'data' },
    ],
    edges: [
      { from: 'client', to: 'game', label: 'plays a match', dashed: false },
      { from: 'client', to: 'api', label: 'opens the board', dashed: false },
      { from: 'game', to: 'score', label: 'match result', dashed: false },
      { from: 'score', to: 'scores', label: 'save match', dashed: false },
      { from: 'score', to: 'queue', label: 'score event', dashed: false },
      { from: 'queue', to: 'updater', label: 'consume', dashed: false },
      { from: 'updater', to: 'redis', label: 'ZADD / ZINCRBY', dashed: false },
      { from: 'api', to: 'redis', label: 'top N, rank', dashed: false },
      { from: 'api', to: 'profiles', label: 'names', dashed: false },
      { from: 'reset', to: 'redis', label: 'read final top', dashed: true },
      { from: 'reset', to: 'scores', label: 'save results', dashed: true },
    ],
  },
  database: {
    replace: false,
    tables: [
      {
        id: 'players',
        name: 'players',
        columns: [
          { name: 'player_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'name', type: 'text', pk: false, fk: null, nullable: false, unique: false },
          { name: 'country', type: 'text', pk: false, fk: null, nullable: true, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: [],
      },
      {
        id: 'scores',
        name: 'scores',
        columns: [
          { name: 'match_id', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'player_id', type: 'text', pk: false, fk: 'players.player_id', nullable: false, unique: false },
          { name: 'points', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'created_at', type: 'timestamptz', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(player_id, created_at DESC) — a player\'s history and rebuilding one score'],
      },
      {
        id: 'season_results',
        name: 'season_results',
        columns: [
          { name: 'season', type: 'text', pk: true, fk: null, nullable: false, unique: false },
          { name: 'player_id', type: 'text', pk: true, fk: 'players.player_id', nullable: false, unique: false },
          { name: 'final_rank', type: 'int', pk: false, fk: null, nullable: false, unique: false },
          { name: 'final_score', type: 'bigint', pk: false, fk: null, nullable: false, unique: false },
        ],
        indexes: ['(season, final_rank) — the Hall of Fame for a season'],
      },
    ],
    relations: [
      { from: 'scores', to: 'players', kind: 'one-to-many', label: 'played by' },
      { from: 'season_results', to: 'players', kind: 'one-to-many', label: 'finished by' },
    ],
  },
  explanation: {
    title: 'Real-time Leaderboard',
    summary:
      'A leaderboard ranks players by score and answers two questions fast: who is in the top N, and what is my rank. The game server reports each match, the result is saved and queued, and a worker updates a Redis sorted set that keeps players in order. Reads come straight from that set.',
    sections: [
      {
        heading: 'Overview',
        body: 'A leaderboard shows players ranked by points. It sounds easy. With 10 million players, "what is my rank?" in SQL means counting every player with a higher score, and that count changes every second.\n- Writes: the game reports a score, we save it, and a worker updates the ranking.\n- Ranking: a Redis sorted set keeps every player in score order all the time.\n- Reads: the top N and one player\'s rank come from that set in milliseconds.',
      },
      {
        heading: 'Requirements',
        body: 'In scope:\n- Update a player\'s score after a match.\n- Show the top N players.\n- Show any player\'s rank, and the players just above and below.\n- Reset the board each season.\n\nOut of scope: friends-only boards, anti-cheat in depth and pushing live updates to every open screen.',
      },
      {
        heading: 'Capacity estimates',
        body: 'Assumptions:\n- 100 million players, 10 million of them active each day.\n- 10 matches per active player a day, and each active player opens the board 5 times a day.\n\nWhich works out to:\n- Score updates: 10 million × 10 = 100 million a day. 100 million ÷ 86,400 seconds ≈ 1.2k a second on average. With a peak of 5 times the average, about 5.8k a second.\n- Board reads: 10 million × 5 = 50 million a day ≈ 580 a second.\n- Scores Database: about 36 bytes a match (id 16, player 8, points 4, time 8) × 100 million = 3.6 GB a day, about 1.3 TB a year.\n- Redis memory: roughly 100 bytes per player for the skip list and the lookup table, so 100 million players ≈ 10 GB. This is an estimate; check your Redis version.\n\nOne Redis node handles far more than 5.8k operations a second. Memory is the limit that matters first.',
      },
      {
        heading: 'Step by step',
        body: '1. The Player (Game Client) plays a match on the Game Server.\n2. The Game Server sends the result to the Score Service.\n3. The Score Service saves the match in the Scores Database.\n4. It puts a score event on the Score Queue.\n5. The Rank Updater reads the event and updates the Leaderboard (Redis Sorted Set).\n6. To view the board, the Player (Game Client) asks the Leaderboard API.\n7. The Leaderboard API reads the top N and the player\'s rank from the Leaderboard (Redis Sorted Set).\n8. It reads names from the Player Profile Database and returns the list.\n9. Once a season, the Season Reset Job saves the final standings to the Scores Database and the board moves to a new key.',
      },
      {
        heading: 'Components',
        body: '- Player (Game Client): the phone or console app. It shows the board and never sets a score.\n- Game Server: runs the match and decides the score, so a modified app cannot cheat.\n- Score Service: checks a result, saves it once and queues it.\n- Score Queue: holds score events so board updates never slow a match down.\n- Rank Updater: a worker that applies each event to the sorted set.\n- Leaderboard API: answers top N and rank, then adds names.\n- Season Reset Job: saves the final standings and starts a new board.\n- Leaderboard (Redis Sorted Set): every player and score, always in order.\n- Scores Database: the permanent record of every match.\n- Player Profile Database: names, avatars and countries.',
      },
      {
        heading: 'Key decisions',
        body: '- Sorted set, not SQL. ORDER BY with a COUNT over millions of rows is slow. A skip list finds a rank in about log2(N) steps.\n- Best score or total score. ZADD with GT keeps the best match; ZINCRBY keeps a running total. Choose by game design, because it changes who wins.\n- Ties. Equal scores are ordered by member id by default. To let whoever got there first win, store score × 10^10 + (10^10 − 1 − time in seconds); 9,800 reached at 1773480413 becomes 98008226519586, well under the 2^53 exact-integer limit of a Redis score.\n- Queue in the middle. A traffic spike makes the board a little late, never makes a match slow.\n- Season key. A new key per season is free to create, and the old one can be archived or expired.\n- Keep the database. Redis can lose data in a crash; the Scores Database can rebuild the board.',
      },
      {
        heading: 'Scaling and failure',
        body: '- Memory first. When one node cannot hold the set, shard it. Shard by player hash: top N means asking every shard and merging, and an exact rank means counting higher scores on every shard. Shard by score range (0 to 2,500, 2,500 to 5,000…): a rank is the players in higher shards plus the rank inside one shard.\n- A hot top. Everyone reads the top 100, so cache that list for 1 to 2 seconds and take it off Redis.\n- Redis loses the board: replay the Scores Database into a new set, or restore a snapshot and replay the queue from the last offset.\n- Duplicates: the match id makes the Score Service save a match once, and the queue can deliver twice because ZADD GT is safe to repeat. ZINCRBY is not, so the updater must remember the match ids it applied.\n- Huge board, small question: for a rank like "top 5%", return an estimate from score buckets rather than an exact number.',
      },
      {
        heading: 'Interview follow-ups',
        body: '- How would you show the rank among a player\'s friends only?\n- How do you build a weekly and an all-time board from the same events?\n- What breaks if two matches for one player finish together?\n- How would you push live changes to a player who is watching the board?\n- When would you use a database index instead of Redis?',
      },
    ],
    get trace() {
      return defaultTrace(simulator)
    },
    code: [
      {
        title: 'Update and read the board',
        language: 'javascript',
        source: `import Redis from 'ioredis'

const redis = new Redis()
const key = 'lb:global:2026-11'

// Best single match: GT sets the score only when the new one is higher.
export const submitBest = (playerId, points) => redis.zadd(key, 'GT', points, playerId)

// Running total: ZINCRBY adds to whatever is there.
export const submitTotal = (playerId, points) => redis.zincrby(key, points, playerId)

export async function top(n) {
  // Highest first: [id, score, id, score, ...]
  const flat = await redis.zrevrange(key, 0, n - 1, 'WITHSCORES')
  const rows = []
  for (let i = 0; i < flat.length; i += 2) rows.push({ rank: i / 2 + 1, playerId: flat[i], score: Number(flat[i + 1]) })
  return rows
}

export async function myRank(playerId) {
  const index = await redis.zrevrank(key, playerId) // counted from 0; null if absent
  return index === null ? null : index + 1
}`,
        versions: [
          {
            language: 'java',
            source: `import java.util.ArrayList;
import java.util.List;
import redis.clients.jedis.RedisClient;
import redis.clients.jedis.params.ZAddParams;
import redis.clients.jedis.resps.Tuple;

public class Leaderboard {
  public record Row(int rank, String playerId, double score) {}

  private static final String KEY = "lb:global:2026-11";
  private final RedisClient redis = RedisClient.create("localhost", 6379);

  // Best single match: GT sets the score only when the new one is higher.
  public void submitBest(String playerId, double points) {
    redis.zadd(KEY, points, playerId, ZAddParams.zAddParams().gt());
  }

  // Running total: ZINCRBY adds to whatever is there.
  public void submitTotal(String playerId, double points) {
    redis.zincrby(KEY, points, playerId);
  }

  public List<Row> top(int n) {
    List<Row> rows = new ArrayList<>();
    int rank = 1;
    for (Tuple t : redis.zrevrangeWithScores(KEY, 0, n - 1)) rows.add(new Row(rank++, t.getElement(), t.getScore()));
    return rows;
  }

  public Long myRank(String playerId) {
    Long index = redis.zrevrank(KEY, playerId); // counted from 0; null if absent
    return index == null ? null : index + 1;
  }
}`,
          },
          {
            language: 'python',
            source: `import redis

r = redis.Redis(decode_responses=True)
KEY = "lb:global:2026-11"

def submit_best(player_id, points):
    # best single match: GT sets the score only when the new one is higher
    r.zadd(KEY, {player_id: points}, gt=True)

def submit_total(player_id, points):
    # running total: ZINCRBY adds to whatever is there
    r.zincrby(KEY, points, player_id)

def top(n):
    rows = r.zrevrange(KEY, 0, n - 1, withscores=True)
    return [{"rank": i + 1, "player_id": pid, "score": int(score)} for i, (pid, score) in enumerate(rows)]

def my_rank(player_id):
    index = r.zrevrank(KEY, player_id)  # counted from 0; None if absent
    return None if index is None else index + 1`,
          },
        ],
      },
      {
        title: 'Tie-break: first to reach the score wins',
        language: 'javascript',
        source: `const SCALE = 10 ** 10 // room for any Unix time in seconds

// Higher points win. For equal points, an earlier time gives a bigger score.
export const packScore = (points, unixSeconds) => points * SCALE + (SCALE - 1 - unixSeconds)

export const unpackScore = (packed) => Math.floor(packed / SCALE)

// 9,800 points reached at 1773480413 (14 March 2026)
console.log(packScore(9800, 1773480413)) // 98008226519586
console.log(unpackScore(98008226519586)) // 9800`,
        versions: [
          {
            language: 'python',
            source: `SCALE = 10**10  # room for any Unix time in seconds

def pack_score(points, unix_seconds):
    # higher points win; for equal points, an earlier time gives a bigger score
    return points * SCALE + (SCALE - 1 - unix_seconds)

def unpack_score(packed):
    return packed // SCALE

print(pack_score(9800, 1773480413))  # 98008226519586
print(unpack_score(98008226519586))  # 9800`,
          },
        ],
      },
    ],
    related: ['Sorted set', 'Skip list', 'Redis', 'Score queue', 'Sharding by score range', 'Season reset'],
  },
  simulator,
}
