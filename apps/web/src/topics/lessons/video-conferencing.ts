import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'A call is not a film',
      text: 'A film can be prepared in advance and buffered. A call cannot: the picture is made right now. If the delay is above about 400 milliseconds, people talk over each other. So a call uses UDP, which never waits for lost packets.',
      focus: ['Participant', 'Other Participants'],
      remember: 'Late is the same as lost.',
    },
    {
      title: 'Two paths',
      text: 'A small control path, called signaling, sets the call up over a WebSocket. It says who joined and how to reach them. A separate media path carries the video. Signaling never carries video.',
      focus: ['Participant', 'Signaling Server'],
    },
    {
      title: 'Find the right room',
      text: 'The Signaling Server checks the meeting and its password. Then the Room Registry says which media server holds the room. New rooms go to the least busy server.',
      focus: ['Signaling Server', 'Meeting DB', 'Room Registry'],
      example: 'GET room:482-193-7765 → sfu-eu-3',
    },
    {
      title: 'Why not everyone to everyone?',
      text: 'In a mesh, each person sends a copy of their video to every other person. One video is 1,540 kbps with audio. With 25 people, each one must upload 24 × 1,540 kbps, about 37 Mbps. A home link uploads about 10 Mbps.',
      focus: ['Participant', 'Other Participants'],
      example: '24 × 1,540 kbps = 36,960 kbps ≈ 37 Mbps',
    },
    {
      title: 'The SFU',
      text: 'An SFU (selective forwarding unit) is a server that receives each person\'s video once and copies the packets to the people who need them. It does not decode anything, so it uses little CPU. Each person uploads one stream, whatever the meeting size.',
      focus: ['Participant', 'SFU Media Server', 'Other Participants'],
      remember: 'Upload once, the server copies.',
    },
    {
      title: 'Simulcast',
      text: 'The browser sends its camera at three qualities at once: 1,500, 500 and 150 kbps. The SFU gives each viewer one layer. A big tile for the speaker, and small thumbnails for the rest. If one viewer\'s network drops, only that viewer gets a lower layer.',
      focus: ['SFU Media Server', 'Other Participants'],
      example: '1 × 1,500 + 15 × 150 + 3 × 40 = 3,870 kbps\nwithout simulcast: 16 × 1,500 + 120 = 24,120 kbps',
    },
    {
      title: 'When UDP is blocked',
      text: 'Most browsers learn their public address from a STUN server and connect directly. Strict firewalls block UDP. Then a TURN Relay copies the media, often over TCP port 443, which looks like normal web traffic. It works, but it costs bandwidth and delay.',
      focus: ['Participant', 'TURN Relay', 'SFU Media Server'],
    },
    {
      title: 'Across the world',
      text: 'People in Mumbai and Dublin each connect to the nearest SFU. The two SFUs link up, so one copy of each stream crosses the ocean instead of one copy for each far viewer.',
      focus: ['SFU Media Server', 'Peer SFU'],
    },
    {
      title: 'Recording and failure',
      text: 'A Recording Worker joins as a hidden viewer and saves 4 second chunks to storage, so recording never slows the call. If a media server crashes, its meetings drop. Clients reconnect through signaling, get a new server and rejoin in a few seconds.',
      focus: ['SFU Media Server', 'Recording Worker', 'Recording Storage'],
    },
  ],
  quiz: [
    {
      question: 'Why does a video call use UDP and not TCP?',
      options: ['UDP is more secure', 'A resent packet arrives too late to be useful, so waiting for it only adds delay', 'TCP cannot carry video', 'UDP needs no network address'],
      answer: 1,
      why: 'TCP holds back everything behind a lost packet. In a call, late is the same as lost.',
    },
    {
      question: 'In a mesh of 25 people, each sending 1,540 kbps, how much does one person upload?',
      options: ['1,540 kbps', 'About 3.9 Mbps', 'About 37 Mbps', 'About 2.2 Mbps'],
      answer: 2,
      why: 'They send a copy to each of the 24 others: 24 × 1,540 = 36,960 kbps.',
    },
    {
      question: 'What does simulcast let the SFU do?',
      options: ['Mix all videos into one picture', 'Give each viewer the quality layer their network can take, without changing anyone else\'s', 'Skip the signaling server', 'Record the meeting'],
      answer: 1,
      why: 'The sender uploads three layers once. The SFU picks per viewer, so one weak connection hurts only that viewer.',
    },
  ],
}

export default lesson
