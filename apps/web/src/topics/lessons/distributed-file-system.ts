import type { Lesson } from '../lessonTypes'

const lesson: Lesson = {
  cards: [
    {
      title: 'A file too big for one disk',
      text: 'A distributed file system stores files that are too big for one computer. It cuts each file into blocks and spreads them over many cheap machines. Google built the first one, GFS. HDFS is the open-source copy.',
      focus: ['Client (HDFS library)', 'NameNode (file and block map, in memory)'],
      example: '1 TB at 100 MB a second from one disk: 2.9 hours\nfrom 100 disks at once: about 105 seconds',
      remember: 'Many disks read faster than one.',
    },
    {
      title: 'Map here, data there',
      text: 'One small machine, the NameNode, keeps the map: which blocks make a file, and where they are. Many DataNodes keep the blocks. The client asks the NameNode where to go, then talks to the DataNodes directly. File bytes never pass through the NameNode.',
      focus: ['NameNode (file and block map, in memory)', 'DataNodes, Rack A (blocks on disk)'],
      example: 'open /data/events/2026-12-19.log\nNameNode: block 1 is on dn7, dn2, dn3',
    },
    {
      title: 'Big blocks',
      text: 'A block is 128 MB in HDFS. A disk spends about 10 ms to find the data and then reads 100 MB a second. With a 4 KB block almost all the time is searching. With 128 MB, the search is under 1% of the time. Big blocks also keep the map small.',
      focus: ['NameNode (file and block map, in memory)'],
      example: '1 TB ÷ 128 MB = 8,192 blocks\n1 TB ÷ 4 KB = 268 million blocks',
    },
    {
      title: 'Three copies in a pipeline',
      text: 'Each block is saved 3 times. The client sends the block to the first DataNode only. That node forwards it to the second, and the second to the third. So the client sends every byte once, even with 3 copies.',
      focus: ['Client (HDFS library)', 'DataNodes, Rack A (blocks on disk)', 'DataNodes, Rack B (blocks on disk)'],
      example: '100 GB ÷ 128 MB = 800 blocks\n800 × 3 = 2,400 copies, 300 GB on disk',
    },
    {
      title: 'Spread over racks',
      text: 'A rack is a shelf of servers that share one switch. If the switch fails, the whole rack is gone. So the second copy goes to another rack. The third goes to a different machine in that same rack. One rack can die and every block still has a copy.',
      focus: ['DataNodes, Rack A (blocks on disk)', 'DataNodes, Rack B (blocks on disk)', 'DataNodes, Rack C (blocks on disk)'],
      example: 'block 1 → dn7 (rack C), dn2 (rack A), dn3 (rack A)',
      remember: 'Never keep all copies in one rack.',
    },
    {
      title: 'Heartbeats find dead machines',
      text: 'Every DataNode tells the NameNode "I am alive" every 3 seconds. If a node is silent for 630 seconds, the NameNode calls it dead. It waits that long on purpose, because a reboot or a short network break would otherwise start a lot of useless copying.',
      focus: ['DataNodes, Rack A (blocks on disk)', 'NameNode (file and block map, in memory)'],
      example: '2 × 300 s + 10 × 3 s = 630 s = 10.5 minutes',
    },
    {
      title: 'Copy what is missing',
      text: 'The Replication Monitor finds every block with fewer than 3 copies and copies it to a new machine. Many machines copy at the same time. When a whole rack of 3 nodes dies, 773 copies of 128 MB are made, 96.6 GB, in 2.7 minutes.',
      focus: ['Replication Monitor (re-copies lost blocks)', 'NameNode (file and block map, in memory)'],
      example: '773 × 128 MB = 96.6 GB\n96.6 GB ÷ (6 nodes × 100 MB/s) = 2.7 minutes',
      remember: 'Failure is normal. Repair by copying.',
    },
    {
      title: 'Erasure coding saves disk',
      text: 'For old data, 3 copies cost 3 times the disk. Erasure coding splits the data into 6 cells and adds 3 parity cells. Any 6 of the 9 cells rebuild everything. That uses 1.5 times the disk and survives 3 lost nodes. But a repair reads 6 cells for each cell it rebuilds.',
      focus: ['Erasure Coding Worker (cold files)'],
      example: '3 copies: 3.0× disk, survives 2\n6 + 3: 1.5× disk, survives 3',
    },
    {
      title: 'Too many small files',
      text: 'The NameNode keeps about 150 bytes in memory for every file and every block. One 1 TB file needs about 1.2 MB. The same 1 TB as 1 MB files needs about 315 MB, 256 times more. So pack small files into big ones.',
      focus: ['NameNode (file and block map, in memory)'],
      example: '1 TB, one file: 8,193 objects\n1 TB, 1 MB files: 2,097,152 objects',
    },
    {
      title: 'A spare NameNode',
      text: 'If the NameNode dies, nothing works. So a Standby NameNode follows a shared log kept on 3 Journal Nodes. A change counts when 2 of the 3 have it. If the active one dies, the Standby takes over, and the old one is fenced off so it cannot write.',
      focus: ['NameNode (file and block map, in memory)', 'Standby NameNode (hot spare)', 'Journal Nodes (3, shared edit log)'],
      example: 'edit #48211 → journal1 ✓ journal2 ✓ journal3 ✗\n2 of 3: saved',
    },
  ],
  quiz: [
    {
      question: 'A client reads a 1 GB file from HDFS. Which machine do the file bytes come from?',
      options: ['The NameNode', 'The DataNodes that hold the blocks', 'The Journal Nodes', 'The Standby NameNode'],
      answer: 1,
      why: 'The NameNode only says where the blocks are. The client then reads the blocks from the DataNodes directly, so the NameNode never carries file data.',
    },
    {
      question: 'Why does HDFS put the second and third copy in a different rack from the first?',
      options: ['It makes writes faster', 'So one failed rack cannot take every copy of a block', 'It saves disk space', 'Racks cannot hold more than one copy'],
      answer: 1,
      why: 'A rack shares a switch and power, so it can fail as a whole. Spreading copies means a block still has a copy somewhere else. The rule also crosses racks only once while writing.',
    },
    {
      question: 'A cluster must store 1 million tiny files of 1 MB each. What breaks first?',
      options: ['The disks fill up', 'The NameNode runs out of memory', 'The network card', 'The heartbeats'],
      answer: 1,
      why: 'The NameNode keeps about 150 bytes for every file and block. Millions of small files make millions of objects, so the memory of one machine is the limit, long before the disks are full.',
    },
  ],
}

export default lesson
