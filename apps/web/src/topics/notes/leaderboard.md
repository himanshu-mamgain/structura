# Real-time Leaderboard

> 💡 **TL;DR**: A **leaderboard** is a list of players sorted by score, and a game must answer two questions on it all day: "who is in the top 10?" and "what is my rank?". With millions of players you cannot sort or count on every request. A **Redis sorted set** keeps every player in score order all the time, so both answers take milliseconds. The game server reports scores, a **queue** carries them, and a worker updates the set.

## At a glance

| Question | Answer |
|---|---|
| The problem | Rank millions of players by score, and answer "top N" and "my rank" in milliseconds |
| The data structure | A Redis sorted set: members (player ids) kept in order by score |
| Cost of one update or rank lookup | About log2(N) steps: 20 for 1 million players, 27 for 100 million |
| Score rule 1 | Best single match: `ZADD key GT score member` |
| Score rule 2 | Running total: `ZINCRBY key points member` |
| Source of truth | The Scores Database, one row per match |
| Reset | A new key per season, such as `lb:global:2026-12` |
| Limit | Memory: roughly 100 bytes per player, so 100 million players ≈ 10 GB |
| Bigger than one node | Shard by score range, so a rank stays cheap to work out |

## What a leaderboard is, and why a database is not enough

A **leaderboard** shows players ordered by points, with the best first. Players check it often, and they care most about one number: their own rank.

Try it with a normal SQL table `scores(player_id, points)`. The top 10 is `ORDER BY points DESC LIMIT 10`. With an index on `points` that is fine. But "what is my rank?" is `SELECT COUNT(*) FROM scores WHERE points > 9800`: the database must count every player ahead of you. With 10 million players that is millions of rows, and the answer changes every second as people finish matches. Doing that for every player who opens the screen does not scale.

Without a better structure you would sort the whole list again and again, or show ranks that are hours old.

## What a Redis sorted set is

**Redis** is a database that keeps all its data in memory (RAM), so it answers in well under a millisecond. It offers several data types. A **sorted set** holds **members** (here, player ids), each with a **score** (here, points). Redis keeps the members in order of score, always, as you add them.

Underneath, a sorted set uses a **skip list**: a sorted linked list with extra "express lanes" on top. The bottom lane links every player in order. The next lane links about every second player, the next about every fourth, and so on. To find a score, start in the top lane, jump as far as you can without passing the target, drop one lane, and repeat. Each lane halves the search, so finding a spot among N players takes about log2(N) steps. Redis also keeps a hash table (a lookup by member), so "what is this player's score?" is one step.

| Players (N) | log2(N) | Steps, rounded up |
|---|---|---|
| 1 million | 19.9 | 20 |
| 10 million | 23.3 | 24 |
| 100 million | 26.6 | 27 |

Ten times more players adds only about 3 steps. That is why one node copes.

The commands we use (a "command" is one instruction sent to Redis):

| Command | What it does | Cost |
|---|---|---|
| `ZADD key score member` | Add a member, or change its score | About log2(N) |
| `ZADD key GT score member` | Change the score only if the new one is higher (Redis 6.2 and later) | About log2(N) |
| `ZINCRBY key points member` | Add points to the member's score | About log2(N) |
| `ZREVRANGE key 0 4 WITHSCORES` | The 5 highest members, with scores | About log2(N) plus 5 |
| `ZREVRANK key member` | The member's position, counted from 0 for the highest | About log2(N) |

## The design

Players never talk to Redis directly. Two paths meet at the sorted set.

**Write path**, when a match ends:
1. The **Game Server** works out the points. The phone must not: a modified app could send any score.
2. The Game Server sends the result to the **Score Service**, which checks that the match id is new and saves the match in the **Scores Database**. This table is the source of truth.
3. The Score Service puts a score event on the **Score Queue** (a list of messages waiting to be handled) and replies at once. A busy board never slows a match.
4. The **Rank Updater**, a worker program, reads events and updates the Redis sorted set.

**Read path**, when a player opens the board:
1. The **Leaderboard API** asks Redis for the top 5 and for the player's rank.
2. Redis holds only ids and scores, so the API fetches names from the **Player Profile Database** in one query.
3. The API returns the list.

A third piece, the **Season Reset Job**, runs once a season (below).

## Follow one match all the way through

The season board has 10 players. Priya (`p_4471`) is rank 8 with a best match of 7,900. She plays a match and scores 9,900.

| Step | What happens | Value |
|---|---|---|
| 1 | The Game Server ends match `m_88f1c2` and works out the score | 9,900 points |
| 2 | The Score Service saves it | `INSERT INTO scores …` |
| 3 | The score event goes on the Score Queue | `{match_id, player_id, points}` |
| 4 | The Rank Updater runs `ZADD lb:global:2026-11 GT 9900 p_4471` | 9,900 is above 7,900, so the score changes |
| 5 | Redis finds the new place in about 24 steps (10 million players) | Priya jumps over 7 players |
| 6 | `ZREVRANK` now returns 0, so her rank is 0 + 1 | **Rank 1** |

The same match on a board that ranks by **total points** looks different. Priya has 125,600 in total; `ZINCRBY` makes it 125,600 + 9,900 = 135,500. Sofia has 140,250, so Priya stays at rank 2. The rule you choose decides who wins.

| Rule | Command | Priya's score | Priya's rank |
|---|---|---|---|
| Best single match | `ZADD … GT` | 7,900 → 9,900 | 8 → 1 |
| Total points | `ZINCRBY` | 125,600 → 135,500 | 2 → 2 |

If Priya had scored 350 on the best-match board, `GT` would ignore it: 350 is below 7,900, so one bad match never lowers a best score.

## Ties

Two players with the same score are ordered by member id (text order) unless you do something. Most games want "whoever got there first stays ahead". Pack the time into the score. A Redis score is a floating-point number that is exact for whole numbers up to 2⁵³ = 9,007,199,254,740,992, so you have room.

```javascript
const SCALE = 10 ** 10 // room for any Unix time in seconds
const packScore = (points, unixSeconds) => points * SCALE + (SCALE - 1 - unixSeconds)
packScore(9800, 1773480413) // 98008226519586
```

This code multiplies the points by 10 billion, then adds a number that gets smaller as time passes (the Unix time is seconds since 1 January 1970). Earlier means a bigger number, so the earlier player ranks higher. For 9,800 points at 1773480413 seconds (14 March 2026): 9,800 × 10,000,000,000 = 98,000,000,000,000, plus 9,999,999,999 − 1,773,480,413 = 8,226,519,586, gives **98,008,226,519,586**. To read the points back, divide by `SCALE` and round down. The largest possible value, 10,000 points, is 10¹⁴, far below 2⁵³.

## The code

This code applies one score and reads the board. `submitBest` uses `GT`; `submitTotal` uses `ZINCRBY`; `top` reads the first N members; `myRank` adds 1 because Redis counts from 0.

```javascript
import Redis from 'ioredis'

const redis = new Redis()
const key = 'lb:global:2026-11'

export const submitBest = (playerId, points) => redis.zadd(key, 'GT', points, playerId)
export const submitTotal = (playerId, points) => redis.zincrby(key, points, playerId)

export async function top(n) {
  const flat = await redis.zrevrange(key, 0, n - 1, 'WITHSCORES') // [id, score, id, score, …]
  const rows = []
  for (let i = 0; i < flat.length; i += 2) rows.push({ rank: i / 2 + 1, playerId: flat[i], score: Number(flat[i + 1]) })
  return rows
}

export async function myRank(playerId) {
  const index = await redis.zrevrank(key, playerId) // null if the player is not on the board
  return index === null ? null : index + 1
}
```

The key `lb:global:2026-11` names the board: global, season 2026-11. `WITHSCORES` makes Redis return the score after each id.

## Seasons

Many games reset the board monthly. Do not delete millions of members; use a new key.
1. At midnight UTC on the 1st, the Season Reset Job reads the final top 3 with `ZREVRANGE … 0 2 WITHSCORES`.
2. It saves the final standings in the `season_results` table, so a Hall of Fame lasts forever.
3. The Rank Updater and the Leaderboard API switch to `lb:global:2026-12`. A sorted set is created by its first write, so the new board is empty and free.
4. The old key gets an expiry of 30 days (`EXPIRE key 2592000`: 30 × 24 × 60 × 60 = 2,592,000 seconds), then Redis deletes it.

## The numbers, worked out

Assume 100 million players, 10 million active each day, 10 matches per active player a day, and 5 board views per active player a day.

- **Score updates**: 10 million × 10 = 100 million a day. 100 million ÷ 86,400 seconds in a day ≈ **1,157 a second** on average. Games peak in the evening, so plan for 5 times that: about **5.8k a second**.
- **Board reads**: 10 million × 5 = 50 million a day ÷ 86,400 ≈ **580 a second**.
- **Scores Database**: about 36 bytes a match (id 16, player 8, points 4, time 8). 100 million × 36 bytes = **3.6 GB a day**, about **1.3 TB a year**.
- **Redis memory**: roughly 100 bytes per player (the skip list node plus the lookup table entry; the exact figure depends on your Redis version). 100 million × 100 bytes ≈ **10 GB**.

One Redis node can handle tens of thousands of operations a second, so throughput is not the limit here. Memory is.

## What it costs and where it stops

- **Memory.** All players live in RAM. Keep only active players on the live board, or only the top part of the table, if memory gets tight.
- **Redis can lose recent writes** in a crash. That is why the Scores Database exists: you can rebuild the board by replaying it.
- **A little delay.** The queue means the board is behind by the time the Rank Updater needs to apply an event, usually under a second.
- **One hot key.** The whole board is one sorted set on one node. Reads can be spread over read replicas (copies of the data), writes cannot.

When one node is not enough, **shard** the board (split it into pieces on several nodes).
- **Shard by player id (hash).** Writes spread evenly, but "top 10" must ask every shard for its top 10 and merge, and an exact rank needs a count of higher scores from every shard.
- **Shard by score range.** For example 4 shards: 0 to 2,499, 2,500 to 4,999, 5,000 to 7,499 and 7,500 to 10,000. A player's rank is the number of players in every higher shard, plus the rank inside their own shard. Keep those shard sizes in a small table and the lookup is cheap. The top shard gets the busiest reads, so cache it.

## How to choose

- **Under a few hundred thousand players, and already on SQL?** An index on points and a `COUNT` for rank is fine. Start simple.
- **Millions of players, live rank?** A Redis sorted set.
- **Rank only needs to be approximate** ("you are in the top 5%")? Keep counts per score bucket and add them up. It is far cheaper than exact rank.
- **A board for one player's friends only?** Build the list of friends' scores and sort it on the fly, because it is small.
- **Hourly, daily or weekly boards?** One key per window, such as `lb:daily:2026-12-03`, each expired after its window.
- **Only the top 100 ever shown, rank for the rest is a number?** Cache the top 100 for 1 to 2 seconds.

## ⚠️ Critical Mistakes

- **Trusting the client's score.** A modified app can send anything. The game server must decide the score.
- **Making Redis the only copy.** One crash loses the board. Save every match in the Scores Database first.
- **Using `ZINCRBY` with a queue that can deliver twice.** The same match is added twice. Remember the match ids you applied, or use `ZADD … GT` for best scores.
- **Deleting last season's members one by one.** It blocks Redis. Use a new key and let the old one expire.
- **Forgetting that `ZREVRANK` starts at 0.** The top player gets 0, so show rank + 1.
- **Ignoring ties.** Equal scores are ordered by player id, which looks random to players. Pack the time into the score.

## Interview Q&As

**Q: Why a sorted set and not SQL with an index?**

A: An index gives the top N quickly, but "my rank" needs a count of every row with a higher score, which grows with the number of players. A skip list finds a rank in about log2(N) steps, so 100 million players take about 27 steps.

**Q: How do you handle a million players with the same score range at the top of the board?**

A: Reads of the top are the hot path, so cache the top 100 for a second or two. For writes, shard by score range so the busy top lives on its own node and can have its own replicas.

**Q: What if Redis loses the board?**

A: Rebuild it from the Scores Database: replay the matches in order, or restore a snapshot and replay the queue from the last offset. For best-score boards, applying `ZADD … GT` twice is harmless; for total-score boards, track match ids so no match is added twice.

**Q: How do you show the rank among friends only?**

A: Read the friends' scores with one `ZMSCORE` call (it returns the scores of many members at once), sort the short list in the service and number it. A friends list of a few hundred people is cheap to sort.

**Q: How would you show live changes while a player watches the board?**

A: Publish the Rank Updater's changes to a channel, and push them to connected clients over WebSockets. Send only changes near the player's own rank, not the whole board.

## Related topics

- [Redis: Basics](/?topic=redis-basics&read): the data types behind a sorted set.
- [Redis: Replication and Cluster](/?topic=redis-replication&read): read replicas and sharding.
- [Distributed Message Queue](/?topic=message-queue&read): the Score Queue and duplicate delivery.
- [Amazon's Sales Rank by Category](/?topic=sales-rank&read): the batch way to build a ranking.
- [Database Sharding](/?topic=database-sharding&read): splitting data across nodes.

## Sources

- Redis: [Sorted sets](https://redis.io/docs/latest/develop/data-types/sorted-sets/)
- Redis: [ZADD command](https://redis.io/docs/latest/commands/zadd/) (the `GT` option arrived in Redis 6.2)
- Redis: [ZREVRANK command](https://redis.io/docs/latest/commands/zrevrank/)
- William Pugh: [Skip Lists: A Probabilistic Alternative to Balanced Trees](https://epaperpress.com/sortsearch/download/skiplist.pdf) (1990)

## Why This Matters

"Design a game leaderboard" is a regular system design question, and the answer rests on one data structure and a few clear choices: who decides the score, best or total, how ties work, and how to shard when memory runs out. The same pattern ranks search results, sellers, drivers and anything else that needs "top N" and "my rank" at once.
