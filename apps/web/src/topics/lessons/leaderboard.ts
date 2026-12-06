import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'Two questions, all day',
      text: 'A leaderboard ranks players by points. Players ask two things: who is in the top 10, and what is my rank. The second one is the hard one.',
      focus: ['Player (Game Client)', 'Leaderboard API'],
    },
    {
      title: 'Why SQL struggles',
      text: 'To find your rank, a database counts every player with more points than you. With 10 million players, that is millions of rows, and the answer changes every second.',
      example: 'SELECT COUNT(*) FROM scores WHERE points > 9800',
    },
    {
      title: 'The sorted set',
      text: 'A Redis sorted set keeps player ids in score order, always. It uses a skip list, which is a sorted list with express lanes. Finding a place takes about log2(N) steps.',
      focus: ['Leaderboard (Redis Sorted Set)'],
      example: '10 million players: about 24 steps. 100 million: about 27.',
      remember: 'Ten times more players adds only about 3 steps.',
    },
    {
      title: 'The server decides the score',
      text: 'A phone app can be edited to lie. So the game server works out the points and sends them to the Score Service. The player never sets a score.',
      focus: ['Game Server', 'Score Service'],
    },
    {
      title: 'Save first, rank second',
      text: 'The Score Service saves every match in the Scores Database. This is the true record. Then it puts an event on the Score Queue and answers at once, so a match never waits for the board.',
      focus: ['Scores Database', 'Score Queue'],
    },
    {
      title: 'Best score or total?',
      text: 'The Rank Updater applies each event. ZADD with GT keeps the best match: it only changes the score if the new one is higher. ZINCRBY adds points to a running total.',
      focus: ['Rank Updater', 'Leaderboard (Redis Sorted Set)'],
      example: 'ZADD lb:global:2026-11 GT 9900 p_4471',
    },
    {
      title: 'Reading the board',
      text: 'The Leaderboard API asks Redis for the top 5 and for your rank. Redis counts ranks from 0, so the API adds 1. Names come from the Player Profile Database in one query.',
      focus: ['Leaderboard API', 'Player Profile Database'],
      example: 'ZREVRANGE lb:global:2026-11 0 4 WITHSCORES\nZREVRANK lb:global:2026-11 p_4471',
    },
    {
      title: 'Ties',
      text: 'Two players with the same score are ordered by their id, which looks random. To let the first player stay ahead, pack the time into the score.',
      example: 'score = points × 10^10 + (10^10 − 1 − time in seconds)',
    },
    {
      title: 'New season, new key',
      text: 'Do not delete millions of players. The Season Reset Job saves the final top players, then everyone switches to a new key. The old key expires after 30 days.',
      focus: ['Season Reset Job', 'Leaderboard (Redis Sorted Set)'],
      example: 'lb:global:2026-11 → lb:global:2026-12',
    },
    {
      title: 'When one node is not enough',
      text: 'At 100 million players the set needs about 10 GB of memory. Then you split it into shards. Splitting by score range keeps a rank cheap: add the players in the higher shards to your place inside your own shard.',
      remember: 'Memory runs out before speed does.',
    },
  ],
  quiz: [
    {
      question: 'Why is "what is my rank?" slow in a plain SQL table?',
      options: ['The table is too small', 'It must count every player with a higher score', 'SQL cannot sort', 'Ranks cannot be stored'],
      answer: 1,
      why: 'The database counts all players ahead of you, and that grows with the number of players. A sorted set finds the place in about log2(N) steps.',
    },
    {
      question: 'On a best-score board, a player scores 350 but their best is 7,900. What does ZADD with GT do?',
      options: ['Lowers the score to 350', 'Adds 350 to the score', 'Does nothing, the score stays 7,900', 'Removes the player'],
      answer: 2,
      why: 'GT sets the score only if the new one is greater, so a bad match never lowers a best score.',
    },
    {
      question: 'Who should decide a match score?',
      options: ['The game client', 'The player', 'The Game Server', 'The Leaderboard API'],
      answer: 2,
      why: 'A phone app can be modified. The server runs the match, so only it can be trusted.',
    },
  ],
}

export default lesson
