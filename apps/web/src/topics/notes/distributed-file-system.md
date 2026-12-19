# Distributed File System (HDFS and GFS)

> 💡 **TL;DR**: A **distributed file system** stores files that are too big, or too many, for one computer. It cuts every file into big pieces called **blocks** (64 to 256 MB), saves several copies of each block on different cheap machines, and keeps one small **map** of "this file is these blocks, and they are on these machines". Machines break every day, so the system notices a dead machine and copies its blocks again. Google built the first one, the **Google File System (GFS)**, in 2003. **HDFS (the Hadoop Distributed File System)** is the open-source copy that big-data tools still use. Without it, you would split files by hand across servers and lose data whenever a disk died.

## At a glance

| | 1 copy | 3 copies, random places | 3 copies, rack-aware | Erasure coding (6 data + 3 parity) |
|---|---|---|---|---|
| Disk used for 1 TB of data | 1 TB | 3 TB | 3 TB | 1.5 TB |
| Lost nodes it survives | None: a dead node loses its blocks | Any 2, but a whole rack can take all 3 copies of a few blocks | Any 2, and a whole rack | Any 3 of the 9 nodes |
| Work to repair 1 lost block | None (it is gone) | Copy 1 block | Copy 1 block | Read 6 cells to rebuild 1 |
| Read speed | One source | Choose the nearest of 3 | Choose the nearest of 3 | Read 6 cells at once; slower when one is lost |
| Use it for | Scratch data you can recompute | Rarely | Hot data, the default | Cold data that is rarely read |

## What a distributed file system is, and why you need one

A **file system** is the part of a computer that stores files and folders on a disk. A normal file system lives on one machine, so a file can never be bigger than that machine's disks, and when the machine dies, the files are gone.

A **distributed file system** spreads the files over many machines but still looks like one big folder tree: `/data/events/2026-12-19.log`. A program opens that path and reads it. It does not know that the file sits on 800 different disks.

Why do you need one?
- **Size.** A day of logs can be 100 GB and a year of crawled web pages can be petabytes (1 PB is 1,000 TB). No single disk holds that.
- **Speed.** Reading 1 TB from one disk at 100 MB a second takes 10,486 s, about 2.9 hours. If the file is spread over 100 disks and read in parallel, it takes about 105 s, under 2 minutes.
- **Safety.** Cheap machines fail all the time. Assume 12 disks in each of 5,000 machines and a yearly failure rate of 3% for a disk (an assumption): 60,000 × 3% = 1,800 dead disks a year, about 5 every day. The file system must treat that as normal.

**What you would do without it:** write your own code to cut files, send pieces to servers, remember where they went and re-copy after every failure. That code is a distributed file system.

## The two kinds of machine

Both GFS and HDFS use the same split. It is the most important idea in this topic.

| Role | HDFS name | GFS name | What it keeps | How big |
|---|---|---|---|---|
| The map keeper | NameNode | master | The folder tree, each file's list of blocks, and where each block's copies are | Small: it fits in the memory of one server |
| The storage machines | DataNodes | chunkservers | The blocks themselves, as ordinary files on local disks | Many: from tens to thousands |

A **block** (GFS says **chunk**) is a fixed-size piece of a file. HDFS uses 128 MB by default. GFS used 64 MB. A client (a program that uses the file system) first asks the NameNode "where is this file?" and then talks to the DataNodes directly. **File bytes never pass through the NameNode.** That is why one NameNode can serve thousands of clients: it only answers small questions.

## How it works underneath

### Why blocks are so big

A hard disk spends about 10 ms to move its head to the right place (a **seek**) and then reads about 100 MB a second. Reading a 4 KB block takes 10 ms + 0.04 ms: nearly all the time is seeking. Reading a 128 MB block takes 10 ms + 1,280 ms: the seek is under 1% of the time. Big blocks also mean fewer blocks, and the NameNode keeps one entry for each block.

The cost: a 1 KB file still gets its own block entry (but uses only 1 KB of disk), and a job that needs only a few bytes still reads a long run. That is fine here: these systems are made for big files that are read from start to end.

### One example, all the way through

A client writes a 100 GB log file with 128 MB blocks and 3 copies. These are the numbers the simulator uses by default.

| Step | What happens | Number |
|---|---|---|
| 1. Count the blocks | 100 GB = 102,400 MB ÷ 128 MB | 800 blocks |
| 2. Count the copies | 800 blocks × 3 copies | 2,400 block copies, 300 GB on disk |
| 3. NameNode memory | (1 file + 800 blocks) × about 150 bytes | about 120 KB |
| 4. Send the data | The client sends each byte once, at 125 MB a second (a 1 Gbit/s network card) | 102,400 ÷ 125 = 819 s, 13.7 min |
| 5. Pipeline | Block 1 goes to `dn7` (rack C), which forwards to `dn2` (rack A), which forwards to `dn3` (rack A) | 2 racks used |

A **rack** is a shelf of servers that share one network switch. Two machines in the same rack talk faster than two in different racks, and a rack can fail as a whole when its switch or power breaks. This is why placement looks at racks.

### Writing: the pipeline

The client does not send the block to three machines. It sends it to the first DataNode only. That node saves the data and passes it on to the second node while it is still receiving, and the second passes it to the third. This is a **pipeline**. The client's network card sends every byte once, even with 3 copies, and the copying uses the bandwidth between the DataNodes. When all three have saved the block, the acknowledgements travel back up the pipeline to the client.

HDFS lets one writer at a time append to a file. GFS also lets many clients append to one file ("record append") and may leave a few duplicate or padded records that readers must skip. Both are made for **write once, then append or read**. Changing bytes in the middle of a file is not supported, so copies can never disagree about old data.

### Where the copies go: rack-aware placement

With 3 copies, the HDFS rule is:
1. The first copy goes to the writer's own machine, or to a random machine if the writer is outside the cluster.
2. The second goes to a machine in a **different rack**.
3. The third goes to **another machine in the same rack as the second**.

The result is two racks used, not three. Why? A copy that crosses between racks is slow and uses the cluster's scarce shared bandwidth, so the write crosses racks only once. And the data still survives a whole rack failing, because the copies are not all in one rack.

What goes wrong with random places? With 9 machines in 3 racks, there are 9 × 8 × 7 ÷ 6 = 84 ways to pick 3 machines. Exactly 1 of the 84 is all three machines of rack A, so about 1 block in 84 has every copy in the rack that dies. In the simulator, with 1 TB (8,192 blocks), random placement and a whole rack dying, 104 blocks lose every copy (the expected value is 8,192 ÷ 84 = about 98). With rack-aware placement, 0 blocks do.

### Reading: nearest copy, and move the computing

The NameNode answers a read with every copy of each block, sorted by distance: same machine, same rack, other rack. The client reads from the nearest one. If that machine is slow or dead, the client tries the next one.

Better still, the job scheduler (**YARN (Yet Another Resource Negotiator)** in Hadoop is one) starts the task on a machine that already holds the block. This is **data locality**: move the code to the data, because code is a few MB and the data is 128 MB per block.

### Heartbeats, block reports and the dead-node timer

- Every DataNode sends the NameNode a **heartbeat** every **3 seconds**: "I am alive, my disks are this full."
- Every DataNode also sends a **block report**, the list of every block it holds, when it starts and then every **6 hours**.
- The NameNode **never saves block locations on disk.** After a restart it rebuilds them from the block reports. That keeps the saved metadata small and always matches what the machines really hold.
- A DataNode that is silent for **630 seconds (10.5 minutes)** is declared dead. HDFS gets that number from 2 × 300 s + 10 × 3 s. The wait is on purpose: if the NameNode copied blocks at the first missed heartbeat, a network blip or a reboot would start terabytes of useless copying.

### Repair: the Replication Monitor

A thread in the NameNode (the **Replication Monitor** in the diagram) scans the block map. A block with fewer live copies than wanted goes on a list, and the blocks with the fewest copies left go first. For each, it picks a surviving copy as the source and a new machine as the target (obeying the rack rule), and tells the source to send the block.

Worked example from the simulator: 100 GB, 128 MB blocks, 3 rack-aware copies, and a whole rack (3 of 9 nodes) dies.

| Step | Number |
|---|---|
| Blocks that lost at least one copy | 513 of 800 |
| Block copies that must be made | 773 |
| Data to copy | 773 × 128 MB = 96.6 GB |
| Speed | 6 surviving nodes × 100 MB/s = 600 MB/s |
| Copy time | 98,944 MB ÷ 600 = 165 s, 2.7 min |
| Total time until safe again | 10.5 min wait + 2.7 min = 13.2 min |
| Blocks lost for good | 0: every block kept at least 1 copy |

During those 13.2 minutes, some blocks have only 1 copy, so another failure could lose them. A bigger cluster repairs faster: 100 nodes copying in parallel at 100 MB/s each is 10 GB a second.

A single node of 24 TB would take 24,000,000 MB ÷ 100 MB/s = 240,000 s (2.8 days) to refill if only one machine did the work. That is why repair is spread over the whole cluster.

### Checksums catch silent corruption

Disks sometimes return wrong bytes without an error. HDFS stores a **CRC32C (a checksum formula, a short number worked out from the bytes)** of every 512 bytes, which is 4 bytes of checksum for every 512 bytes of data, 0.8% extra. The client checks it on every read. A bad block is reported, the NameNode copies a good one, and the bad copy is deleted. A background scanner also reads every block every few weeks, so rarely read blocks are checked too.

### The small-files problem

The NameNode keeps one object in memory for each file, folder and block, about **150 bytes** each (a rule of thumb from the Hadoop documentation and community). So its memory depends on how many files you have, not how big they are.

| Layout of 1 TB | Files | Blocks | NameNode objects | Memory |
|---|---|---|---|---|
| One big file, 128 MB blocks | 1 | 8,192 | 8,193 | about 1.2 MB |
| 1 MB files | 1,048,576 | 1,048,576 | 2,097,152 | about 315 MB |

That is 256 times more memory for the same data. A cluster with 100 million files and 200 million blocks needs 300 million × 150 bytes = 45 GB of memory in one JVM (Java virtual machine, the program that runs the NameNode). That is near the practical limit. Teams pack small files into big ones (Parquet files, SequenceFiles, or an archive), or split the folder tree over several NameNodes (**federation**).

### Erasure coding: half the disk, more work to repair

Three full copies cost **200% extra disk**. **Erasure coding** (the same idea as **RAID (redundant array of independent disks)** 5 and 6, but across machines) cuts the data into 6 data cells and works out 3 **parity** cells, extra cells made with Reed-Solomon maths (the technique that lets a scratched compact disc or a smudged barcode still be read). Any 6 of the 9 cells are enough to rebuild all of the data. The HDFS 3 policy is called RS-6-3, for Reed-Solomon, 6 data, 3 parity, with 1 MB cells.

| | 3 copies | Erasure coding 6 + 3 |
|---|---|---|
| Disk for 1 TB | 3 TB (200% extra) | 1.5 TB (50% extra) |
| Survives | 2 lost copies of one block | Any 3 of 9 cells |
| Repair one lost cell/copy | Read 1, write 1 | Read 6, write 1 |
| Writing | Pipeline | Client works out parity, sends 9 cells at once |
| Small files | Fine | Wasteful: a file smaller than 6 blocks gets small stripes |

In the simulator with 1 TB and a whole rack dying, erasure coding loses nothing: each group of 9 cells loses exactly 3. The cost shows in the repair: 512 GB of cells are lost, and rebuilding them reads 6 × 512 GB = 3 TB. At 6 × 100 MB/s that takes about 87 minutes, against 28 minutes to re-copy the same rack's data when it was stored as 3 random copies. With 4 dead nodes, erasure coding loses every group, because only 5 of the 9 cells are left and 6 are needed.

So the common plan is: keep **hot data** (read often, written lately) as 3 copies, and move **cold data** (old, rarely read) to erasure coding with a background job (the Erasure Coding Worker in the diagram).

### When the NameNode itself dies

In the first version of HDFS, the NameNode was a **single point of failure**: if it died, the whole file system was down. Today:
1. The active NameNode writes every change (create file, add block, rename) to the **edit log**, stored on **3 Journal Nodes**. A change counts as saved when **2 of 3** (a majority) have it. One Journal Node can be down.
2. A **Standby NameNode** reads the same log and keeps its own copy of the map up to date. The DataNodes send block reports to both.
3. If the active one dies, a failover controller (it uses **ZooKeeper**, a small service that machines use to agree on who is the leader) promotes the Standby, usually within a minute (it depends on the setup).
4. The old NameNode is **fenced**: cut off from the Journal Nodes, so it cannot write. Without fencing, a slow "dead" NameNode could wake up and write alongside the new one (**split brain**), and the file system would be corrupted.

GFS used a single master with a shadow master that could only read. Google later replaced GFS with **Colossus**, which keeps metadata in a sharded table store so that there is no single NameNode limit.

## What it costs, and where it stops

- **Disk:** 3× with copies, 1.5× with erasure coding 6 + 3.
- **Network:** the write sends data over the network 3 times (one hop between racks); a node failure re-copies its whole disk.
- **Memory:** the NameNode needs 150 bytes for every file and block, so about 45 GB for 300 million objects. This is the real limit of one NameNode.
- **Latency:** opening a file costs a call to the NameNode, and reading starts only after it. This is not for small, fast look-ups. Use a database or a key-value store for those.
- **No random writes:** you can append, not edit in the middle.
- **Work to run:** the cluster needs people to run it. Today many teams use an object store such as **S3 (Amazon Simple Storage Service)** instead, because it gives big, durable files without a NameNode to run.

## How to choose

- **Big files, written once, read in full by many jobs on the same cluster** (logs, web crawls, machine-learning training data): HDFS or GFS-style storage, with compute next to the data.
- **Files that anyone on the internet should fetch, or storage you do not want to run yourself:** an object store (S3). See the Object Storage topic.
- **Small files and fast random reads or writes:** a database, or a key-value store, not a distributed file system.
- **A shared folder for laptops:** a network file system (NFS) or file sync, not HDFS.
- **Hot data:** 3 rack-aware copies. **Cold data:** erasure coding.
- **A small cluster of fewer than 9 nodes:** erasure coding 6 + 3 puts each of its 9 cells on a different node, so it needs at least 9. Use copies.

## ⚠️ Critical Mistakes

- **Storing millions of small files.** The NameNode runs out of memory long before the disks fill. Pack them into big files.
- **Putting all copies in one rack.** One switch failure then loses data. Use rack-aware placement.
- **Using 1 copy "to save disk".** A single dead machine loses data. With 9 nodes and 1 copy, one failure lost 91 of 800 blocks in the simulator.
- **Making the dead-node timer very short.** A reboot or a network blip then starts terabytes of copying and makes the failure worse.
- **Running the NameNode without a Standby, or without fencing.** A single failure stops everything, and a wrong failover can corrupt the data.
- **Erasure coding hot data.** Every read touches 6 nodes and every repair reads 6 times as much.
- **Forgetting the repair window.** After a failure the cluster is less safe until the copying ends, in the simulator 13.2 minutes. A second failure then can lose data.
- **Sending file bytes through the NameNode.** Clients must read and write on the DataNodes directly.

## Interview Q&As

**Q: Design a distributed file system, scoping the requirements yourself** ([Databricks, PracHub](https://prachub.com/interview-questions/design-a-distributed-file-system-scoping-the-requirements-yourself))

A: As reported, it is a short prompt and you must set the scale, the rules for reading and writing, and the durability yourself. Start by asking: how big are the files (gigabytes to terabytes), how are they used (written once, read many times), and is a lost file ever acceptable (no). Then say the main idea in one line: "I would split the metadata from the data." Draw a NameNode that keeps the folder tree and the block map in memory, many DataNodes that keep 128 MB blocks, and clients that read and write blocks directly. Then cover: 3 rack-aware copies, heartbeats every 3 s, a dead-node timer of about 10 minutes, a Replication Monitor, checksums, and a Standby NameNode with a shared log. Give numbers: 1 TB is 8,192 blocks, 3 TB on disk, 1.2 MB of NameNode memory. Say this in the interview: "Failure is normal, so I detect it with heartbeats and repair it by copying."

**Q: Design a hierarchical file system, storing the bytes on your own storage nodes** ([Databricks, PracHub](https://prachub.com/interview-questions/design-a-hierarchical-file-system))

A: As reported, it asks for a folder tree with files, built without an existing blob store, so you store the raw bytes yourself. Treat it as a close cousin of this topic. Keep the tree in a metadata service: a table of inodes (one row for each file or folder) with a parent id and a name, and a unique index on (parent id, name) so that a path is walked one name at a time. Put the bytes in blocks on storage nodes, and keep the list of blocks for each file in the metadata. Rename and move are then only metadata changes, which is cheap, while delete marks the file and frees the blocks later. Say what you leave out (permissions, quotas, hard links) and why.

**Q: Why is the block 128 MB and not 4 KB?**

A: A disk seeks for about 10 ms and then reads about 100 MB a second. A 4 KB block is 99.6% seek. A 128 MB block takes 1,280 ms to read, so the seek is under 1%. Big blocks also keep the NameNode's map small: 1 TB is 8,192 blocks, against 268 million blocks of 4 KB. The price is that small files waste NameNode entries, and that is fine for the workload.

**Q: What happens when a DataNode dies?**

A: Its heartbeats stop. After 630 s the NameNode marks it dead and removes its blocks from the map. The Replication Monitor finds every block with fewer than 3 copies and tells a surviving node to copy it to a new node, obeying the rack rule. Clients that were reading from the dead node move to the next copy. In the simulator, a whole dead rack of 100 GB data repairs 96.6 GB in 2.7 minutes, and the cluster is safe again 13.2 minutes after the failure.

**Q: What if the NameNode dies?**

A: With a single NameNode the whole system stops. So run an active and a Standby NameNode that share an edit log on 3 Journal Nodes, where a change counts when 2 of 3 have it. The Standby replays the log, so it can take over in about a minute. The old one is fenced so only one NameNode can write. A restart from only the saved log and the last checkpoint would take far longer, because the NameNode would also wait for block reports from every DataNode.

**Q: Why not put all three copies in one rack, or in three racks?**

A: One rack makes writes cheap but a single switch or power failure loses all three. Three racks survive anything but make every write cross racks twice, which uses the scarce bandwidth between racks. HDFS picks the middle: 1 copy in one rack and 2 in another, so the write crosses racks once and a rack failure leaves at least 1 copy. With random places, 1 of the 84 possible triples is exactly the dead rack, so about 1 block in 84 is lost when one rack dies: 104 of 8,192 in the simulator.

**Q: When is erasure coding better than three copies, and what does it cost?**

A: When data is cold and large. 6 + 3 stores 1.5× instead of 3×, so 1 PB of data needs 1.5 PB instead of 3 PB, and it survives 3 lost nodes instead of 2. The cost is that a repair reads 6 cells for each one rebuilt (3 TB of traffic to restore 512 GB), reads touch 6 nodes, and small files do not suit it. So use copies for hot data and erasure coding for old data.

**Q: What breaks at 10× the files?**

A: The NameNode's memory. At 150 bytes for each file and block, 300 million objects take 45 GB, and 3 billion objects would take 450 GB, which one JVM cannot handle without long pauses. Fixes: pack small files, split the namespace over several NameNodes (federation), or move to a design with sharded metadata such as Colossus.

**Q: How would you test it?**

A: Kill a DataNode, then a rack, then 4 nodes, while a client keeps reading, and check that reads continue and that the number of under-replicated blocks falls to 0. Corrupt one byte in a block and check that the checksum catches it and the block is re-copied. Fail over the NameNode during a write and check that the file is intact. Time the repair and compare it with the estimate: bytes ÷ (surviving nodes × 100 MB/s).

## Related topics

- [Object storage](/?topic=object-storage&read): S3-style storage with flat keys and erasure coding, the main modern alternative.
- [Leader election](/?topic=leader-election&read): how one machine, like the active NameNode, is chosen and the old one fenced.
- [Consistent hashing](/?topic=consistent-hashing&read): another way to spread data over machines when the map must not be central.
- [Database sharding](/?topic=database-sharding&read): splitting data over nodes by a key, the idea behind a federated NameNode.
- [Storage engines](/?topic=storage-engines&read): how one machine lays data out on its own disk.
- [File sync](/?topic=file-sync&read): block-based sync for user files, a different problem with the same chunking idea.

## Sources

- Ghemawat, Gobioff and Leung, "The Google File System", SOSP 2003 (64 MB chunks, a single master, 3 replicas by default, leases, record append).
- Apache Hadoop documentation, "HDFS Architecture" and "HDFS Erasure Coding" (128 MB default block, 3 replicas, rack awareness, heartbeats, block reports, RS-6-3-1024k), release 3.x.
- Apache Hadoop documentation, "HDFS High Availability Using the Quorum Journal Manager" (Journal Nodes, Standby, fencing).
- Apache Hadoop `hdfs-default.xml` (`dfs.heartbeat.interval` 3 s, `dfs.namenode.heartbeat.recheck-interval` 300 s, `dfs.blockreport.intervalMsec` 6 hours, `dfs.bytes-per-checksum` 512).
- Reported questions: [Databricks, design a distributed file system, scoping the requirements yourself](https://prachub.com/interview-questions/design-a-distributed-file-system-scoping-the-requirements-yourself), [Databricks, design a hierarchical file system](https://prachub.com/interview-questions/design-a-hierarchical-file-system).
- The simulator in this topic: 9 DataNodes in 3 racks, a fixed random seed, a file of 1 GB to 1 TB, and stated assumptions (150 bytes per NameNode object, 100 MB/s per node while copying, a 1 Gbit/s client).
- Written from scratch; no text or diagrams were copied from other sources.

## Why This Matters

Almost every big system keeps data in something shaped like this: a small map, many big blocks, copies in different racks, and a loop that repairs damage. Once you know it, object stores, cloud disks and databases that replicate their data look familiar. The ideas to carry away are short: separate the metadata from the data, spread copies so that one failure cannot take them all, treat failure as normal and repair it by copying, and watch the memory of whatever keeps the map.
