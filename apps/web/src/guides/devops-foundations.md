# DevOps Foundations in Two Weeks: Linux, Bash, Networking, Git, Docker and a First Pipeline

This guide is a two-week starting plan for moving from backend development into DevOps. It is written for someone who already uses AWS at work (ECR, ECS, VPCs, subnets, security groups, an ALB, Fargate) but wants the base under it: the Linux terminal, shell scripts, networking commands, Git, Docker and CI/CD (continuous integration and continuous delivery: automatically testing and shipping every change). Plan on one to two hours a day.

> 💡 **How to read this guide**: Each chapter is one or two days. It starts with what you will learn, then the commands to type, one by one, with what each part means. Then comes a small exercise and interview questions with answers. This is a plan, not a record yet: no command output is copied here. Where the guide says what to look for in an output, it describes it in words; type the commands yourself and look at your own output. When you finish an exercise, change its ⏳ to ✅.

## Plan status at a glance

| Day | Chapter | Exercise | Status |
| --- | --- | --- | --- |
| 1–2 | 1. Files and permissions | Build a folder tree and lock down a secrets file | ⏳ **Pending** |
| 3–4 | 2. Processes, services and logs | Run a Node app as a systemd service | ⏳ **Pending** |
| 5–6 | 3. Networking from the terminal | Trace one request: DNS, port, HTTP | ⏳ **Pending** |
| 7 | 4. Bash scripting | A disk-space alert script, run by cron | ⏳ **Pending** |
| 8–9 | 5. Git properly | Branch, conflict, rebase, revert | ⏳ **Pending** |
| 10–11 | 6. Docker in depth | Small image, volume, docker compose with Postgres | ⏳ **Pending** |
| 12–13 | 7. Your first pipeline | GitHub Actions: test, build, push to a registry | ⏳ **Pending** |
| 14 | 8. Put it together | One-page notes and the next month's plan | ⏳ **Pending** |

Where these two weeks lead:

```mermaid
flowchart TD
  A["Week 1<br/>Linux, Bash, networking"] --> B["Week 2<br/>Git, Docker, CI"]
  B --> C["Month 2<br/>AWS course + Terraform"]
  C --> D["Month 3<br/>Kubernetes"]
  D --> E["Flagship project<br/>Terraform + ECS or EKS + CI/CD + monitoring"]
```

### Where to practise

You need a real Linux shell. Any one of these works:

- **Ubuntu on your own laptop.** Best: you live in the terminal every day.
- **WSL (Windows Subsystem for Linux)** on Windows: `wsl --install` in PowerShell gives you Ubuntu inside Windows.
- **A small EC2 instance** (a virtual server on AWS). Use a free-tier type, and stop it when you finish, or it keeps costing money.

Rule for the two weeks: do everything from the terminal, even things you could click.

## Chapter 1: Files and permissions (days 1–2)

> 📘 **Read alongside**: [Linux and operating system fundamentals](/?guide=linux-os-fundamentals), from your day-one notes: the kernel, distributions, the shell, permissions, processes, memory and systemd, explained in depth.

### 1.1 The file system

Linux has one tree that starts at `/` (the root). There are no drive letters like `C:`. The folders you will meet most:

| Folder | What lives there |
| --- | --- |
| `/home/<you>` | Your own files. `~` is a short way to write it |
| `/etc` | Configuration files, such as `/etc/hosts` and `/etc/ssh/sshd_config` |
| `/var/log` | Log files |
| `/usr/bin`, `/bin` | Programs you can run |
| `/tmp` | Temporary files, often cleared on reboot |
| `/proc` | Not real files: a live view of the running system and processes |

### 1.2 Moving around

```bash
pwd                 # print working directory: where am I?
ls -la              # list everything here, including hidden files (names that start with .)
cd /var/log         # change directory
cd ~                # go home
cd -                # go back to the last folder
mkdir -p lab/app/logs   # make folders; -p makes the parents too and doesn't fail if they exist
touch lab/app/.env      # make an empty file
cp -r lab lab-backup    # copy; -r copies folders and everything inside
mv lab-backup old-lab   # move or rename
rm -r old-lab           # delete; there is no recycle bin, so read the command twice
```

Reading files:

```bash
cat /etc/os-release     # print a whole file (here: which Linux you run)
less /var/log/syslog    # scroll a big file; q to quit, / to search
head -n 20 file.txt     # first 20 lines
tail -n 50 file.txt     # last 50 lines
tail -f app.log         # follow: keep printing new lines as they are written
```

Finding things:

```bash
find ~ -name "*.log" -size +10M   # files ending in .log, bigger than 10 MB, under your home
grep -rn "ERROR" /var/log/        # search inside files: -r every file in folders, -n show line numbers
grep -i "timeout" app.log | wc -l # -i ignore case; | sends the output to wc, which counts lines
```

The `|` (pipe) is the most important idea in the shell: the output of one command becomes the input of the next. Small tools, joined by pipes, do big jobs.

### 1.3 Permissions

`ls -l` shows a line like `-rw-r--r-- 1 himanshu dev 512 Dec 25 10:00 notes.txt`. Read the first part in groups:

| Part | Meaning |
| --- | --- |
| `-` | A file (`d` would be a directory) |
| `rw-` | The owner (`himanshu`) can read and write |
| `r--` | The group (`dev`) can only read |
| `r--` | Everyone else can only read |

Each permission is a number: read = 4, write = 2, execute = 1. Add them for each group. So `rw-` is 4 + 2 = 6, and `r--` is 4. `rw-r--r--` is **644**.

| Number | Letters | Typical use |
| --- | --- | --- |
| 644 | `rw-r--r--` | Normal files |
| 600 | `rw-------` | Secrets: only the owner can read, such as an SSH key or `.env` |
| 755 | `rwxr-xr-x` | Scripts and folders everyone may run or enter |
| 700 | `rwx------` | A private folder, such as `~/.ssh` |

```bash
chmod 600 lab/app/.env        # only you can read and write it
chmod +x deploy.sh            # make a script executable
sudo chown www-data:www-data /srv/site -R   # change owner and group; -R for everything inside
sudo -i                       # become root (the admin user); exit to leave. Use rarely
```

`sudo` runs one command as root. SSH refuses to use a private key that others can read, so `chmod 600 key.pem` is something you will type a lot on EC2.

### 1.4 Exercise ⏳ Pending

1. Make `~/lab/app/{logs,config}` with one `mkdir -p` command. (The `{a,b}` part makes both.)
2. Put a fake `DB_PASSWORD=change-me` in `~/lab/app/config/.env` and set it to 600.
3. Find every `.log` file under `/var/log` bigger than 1 MB.
4. Count how many lines in `/var/log/syslog` (or `journalctl` on newer systems) contain "error", ignoring case.

### Interview questions

**Q: What does `chmod 755` mean?**

A: The owner can read, write and execute (7 = 4 + 2 + 1); the group and everyone else can read and execute (5 = 4 + 1). It is the usual setting for scripts and folders.

**Q: Your SSH login to an EC2 instance says "UNPROTECTED PRIVATE KEY FILE". Why, and how do you fix it?**

A: SSH refuses a private key that other users could read. Run `chmod 400 key.pem` (or 600) so only you can read it.

**Q: How do you find which files are filling the disk?**

A: `df -h` shows how full each disk is. Then `du -sh /var/* | sort -h` shows the size of each folder, biggest last; repeat inside the biggest one. Usual suspects: logs in `/var/log`, old Docker images (`docker system df`), and deleted files a process still holds open (`lsof +L1`).

**Q: What is the difference between a hard link and a soft link?**

A: A soft (symbolic) link, made with `ln -s`, is a pointer to a path, like a shortcut; it breaks if the target moves. A hard link is a second name for the same data on disk; the data stays until every name is deleted.

## Chapter 2: Processes, services and logs (days 3–4)

### 2.1 Processes

A **process** is a running program. Each one has a PID (process ID, a number) and an owner.

```bash
ps aux | grep node      # every process; filter for node
top                     # live view of CPU and memory; q to quit (htop is nicer if installed)
kill 4120               # politely ask process 4120 to stop (sends SIGTERM)
kill -9 4120            # force it to stop now (SIGKILL); it can't clean up, so use it last
free -h                 # memory: total, used, available
uptime                  # how long it has run, and the load average
```

`SIGTERM` and `SIGKILL` are **signals**: messages the system sends a process. A well-written app catches `SIGTERM`, finishes its current requests and exits. ECS and Kubernetes send `SIGTERM` first when they stop a container, then `SIGKILL` after a grace period (30 seconds by default in both).

The **load average** in `uptime` is three numbers: the average number of processes running or waiting for the CPU over the last 1, 5 and 15 minutes. On a 2-core machine, a load of 2 means fully busy; 6 means work is queuing.

### 2.2 Services with systemd

Servers run long-lived programs as **services**, managed by **systemd**, the program that starts everything when Linux boots. You control it with `systemctl`:

```bash
systemctl status nginx          # is it running? recent log lines too
sudo systemctl start nginx      # start now
sudo systemctl enable nginx     # start on every boot
sudo systemctl restart nginx    # stop and start
systemctl list-units --type=service --state=running   # everything running
```

To run your own Node.js app as a service, you write a **unit file**. This one starts `server.js`, restarts it if it crashes, and runs it as a normal user rather than root:

```ini
# /etc/systemd/system/lab-app.service
[Unit]
Description=Lab Node.js app
After=network.target

[Service]
User=himanshu
WorkingDirectory=/home/himanshu/lab/app
ExecStart=/usr/bin/node server.js
Restart=on-failure
Environment=PORT=3000

[Install]
WantedBy=multi-user.target
```

`After=network.target` waits for networking before starting. `Restart=on-failure` restarts it when it exits with an error. `WantedBy=multi-user.target` is what `enable` hooks into, so it starts on boot. Then:

```bash
sudo systemctl daemon-reload        # tell systemd a unit file changed
sudo systemctl enable --now lab-app # enable and start in one go
```

### 2.3 Logs

```bash
journalctl -u lab-app -f              # follow one service's logs
journalctl -u lab-app --since "10 min ago"
journalctl -p err -b                  # only errors since the last boot (-b)
tail -f /var/log/nginx/error.log      # apps that write their own log files
```

### 2.4 Exercise ⏳ Pending

1. Write a tiny `server.js` that answers "ok" on port 3000, and run it with the unit file above.
2. Check it with `curl localhost:3000`.
3. Kill its process with `kill -9` and watch systemd start it again (`systemctl status lab-app` shows a new PID).
4. Find the restart in `journalctl -u lab-app`.

### Interview questions

**Q: What is the difference between `kill` and `kill -9`?**

A: `kill` sends `SIGTERM`, which the program can catch to finish work and exit cleanly. `kill -9` sends `SIGKILL`, which the kernel enforces at once: no clean-up, open requests are cut. Use `SIGTERM`, wait, and only then `SIGKILL`.

**Q: A service won't start after a reboot. How do you debug it?**

A: `systemctl status <name>` for its state and last log lines, then `journalctl -u <name> -b` for the full log since boot. Check `systemctl is-enabled <name>` (maybe it was never enabled), the unit file's paths and user, and whether something it needs (network, a mount, a database) wasn't ready.

**Q: The server is slow. What do you look at first?**

A: `uptime` for load against the number of cores, `top` for which process uses CPU or memory, `free -h` for memory and swap, `df -h` for a full disk, and `iostat` or `top`'s `wa` value for disk waiting. Then the app's own logs.

## Chapter 3: Networking from the terminal (days 5–6)

### 3.1 What you need to know first

- An **IP address** says which machine; a **port** says which program on it. Port 22 is SSH, 80 is HTTP, 443 is HTTPS, 5432 is PostgreSQL.
- **DNS** (domain name system) turns a name into an IP address.
- A program **listens** on a port. If it listens on `127.0.0.1` (localhost), only the same machine can reach it. If it listens on `0.0.0.0`, any network can reach it. This is the classic reason "it works on the server but not from outside", and inside a container.

The [OSI model topic](/topic/osi-model/?read) explains the layers under these commands.

### 3.2 The commands

```bash
ip a                        # this machine's network interfaces and IP addresses
ip route                    # where packets go; the "default via" line is the way out
ss -tlnp                    # what listens: -t TCP, -l listening, -n numbers, -p which process
dig +short example.com      # DNS: which IP does the name point to?
dig example.com NS          # which name servers answer for it
cat /etc/resolv.conf        # which DNS server this machine asks
curl -v https://example.com # an HTTP request with every detail: DNS, connect, TLS, headers
curl -I https://example.com # headers only
nc -zv db.internal 5432     # netcat: can I open a TCP connection to this port at all?
traceroute -n example.com   # the routers on the way (mtr is a live version)
```

### 3.3 Debugging "I can't reach it", in order

```mermaid
flowchart TD
  A["curl fails"] --> B{"Does the name resolve?<br/>dig +short"}
  B -- no --> B1["DNS problem: record, resolv.conf, VPC DNS"]
  B -- yes --> C{"Can I open the port?<br/>nc -zv host port"}
  C -- "timeout" --> C1["Network path: security group, NACL, route table, firewall"]
  C -- "refused" --> C2["Nothing listens there: check ss -tlnp on the server"]
  C -- yes --> D{"Does HTTP answer?<br/>curl -v"}
  D -- "TLS error" --> D1["Certificate or hostname problem"]
  D -- "4xx / 5xx" --> D2["The app answers: read its logs"]
```

Learn this difference by heart: a **timeout** means packets are dropped on the way (a firewall or security group says nothing), while **connection refused** means the machine answered but nothing listens on that port.

### 3.4 Exercise ⏳ Pending

1. With your lab app from Chapter 2 running, find it in `ss -tlnp`. Does it listen on `127.0.0.1` or `0.0.0.0`?
2. From another machine (or your phone on the same Wi-Fi), try to reach it. Change the address it listens on and try again.
3. Run `curl -v` against a real HTTPS site and point to the DNS, connect, TLS and HTTP parts in the output.
4. `nc -zv` a port that is open and one that is closed, and note the two different errors.

### Interview questions

**Q: An app on an EC2 instance works with `curl localhost` but not from the internet. What do you check?**

A: In order: `ss -tlnp` to see if it listens on `0.0.0.0` and not just `127.0.0.1`; the instance's firewall (`ufw status`); the security group's inbound rule for that port; the subnet's network ACL; and that the instance is in a public subnet with a public IP and a route to an internet gateway. A timeout points at the network path; "connection refused" points at the listener.

**Q: What is the difference between TCP and UDP?**

A: TCP opens a connection with a handshake and delivers every byte in order, resending lost ones. UDP sends single packets with no connection and no resending. Web, SSH and databases use TCP; DNS lookups and live audio or video usually use UDP.

**Q: What happens when you run `curl https://example.com`?**

A: DNS turns the name into an IP; TCP connects to port 443; TLS checks the certificate and agrees on keys; curl sends the HTTP request and prints the response. `curl -v` shows each of these steps.

## Chapter 4: Bash scripting (day 7)

### 4.1 The parts you need

A script is a file of commands with `#!/usr/bin/env bash` on the first line (the **shebang**, which says which program runs it).

```bash
#!/usr/bin/env bash
set -euo pipefail   # stop on any error (-e), on unset variables (-u), and on errors inside pipes

NAME="${1:-world}"          # first argument, or "world" if none was given
echo "Hello, $NAME"

for f in /var/log/*.log; do         # a loop
  [ -s "$f" ] && echo "$f is not empty"   # [ -s file ] is true if the file has data
done

if curl -fsS http://localhost:3000 > /dev/null; then   # -f fails on HTTP errors; output thrown away
  echo "app is up"
else
  echo "app is down" >&2   # >&2 writes to the error stream
  exit 1                   # a non-zero exit code means failure
fi
```

Every command returns an **exit code**: 0 means success, anything else means failure. `$?` holds the last one. CI pipelines, systemd and `if` all decide on exit codes.

`set -euo pipefail` is the first line to add to every script: without it, a script carries on after a failed command and can do damage with an empty variable.

### 4.2 The exercise: a disk-space alert ⏳ Pending

This script checks how full the main disk is and complains when it passes a limit:

```bash
#!/usr/bin/env bash
set -euo pipefail

LIMIT="${1:-80}"   # percent; first argument or 80
USED=$(df --output=pcent / | tail -n 1 | tr -dc '0-9')   # "  42%" → 42

if (( USED >= LIMIT )); then
  echo "$(date -Is) disk / is ${USED}% full (limit ${LIMIT}%)" >&2
  exit 1
fi
echo "$(date -Is) disk / is ${USED}% full, ok"
```

`df --output=pcent /` prints the used percentage of `/`; `tail -n 1` drops the header line; `tr -dc '0-9'` deletes everything that isn't a digit. `(( ))` does number comparisons. `date -Is` prints the time in ISO format.

Then run it every 15 minutes with **cron**, the built-in scheduler. `crontab -e` opens your schedule; add:

```bash
*/15 * * * * /home/himanshu/lab/disk-check.sh 80 >> /home/himanshu/lab/disk.log 2>&1
```

The five fields are minute, hour, day of month, month and day of week; `*/15` means every 15 minutes. `>> file 2>&1` appends both normal and error output to the log.

Stretch goal: when the disk is too full, send the message to a Slack or Discord webhook with `curl -X POST -d …`.

### Interview questions

**Q: What does `set -euo pipefail` do?**

A: `-e` stops the script when a command fails; `-u` stops it when it uses a variable that was never set; `-o pipefail` makes a pipe fail if any command in it fails, not just the last one. Together they stop a script from carrying on in a broken state.

**Q: What is `2>&1`?**

A: Every program has two output streams: standard output (1) and standard error (2). `2>&1` sends errors to the same place as normal output, so `> file 2>&1` captures both.

**Q: How would you run a script every day at 2 AM?**

A: A cron line `0 2 * * * /path/script.sh`: minute 0, hour 2, every day. On modern systems a systemd timer is an alternative, with better logs in `journalctl`. In the cloud, a scheduled job such as EventBridge Scheduler or a Kubernetes CronJob does the same.

## Chapter 5: Git properly (days 8–9)

### 5.1 How Git thinks

Git stores **commits**: snapshots of your files, each pointing to its parent. A **branch** is just a name pointing to one commit. `HEAD` is where you are now. Merging and rebasing are two ways to join branches.

```mermaid
gitGraph
  commit id: "a"
  commit id: "b"
  branch feature
  commit id: "c"
  commit id: "d"
  checkout main
  commit id: "e"
  merge feature id: "merge"
```

### 5.2 The commands that matter

```bash
git switch -c feat/healthcheck   # make a branch and move to it
git add -p                       # pick which changes to stage, piece by piece
git commit -m "feat: add /health route"
git log --oneline --graph --all  # the history as a picture
git diff main...HEAD             # what this branch changed since it left main
git fetch && git rebase origin/main   # replay your commits on top of the latest main
git merge --no-ff feat/healthcheck    # join a branch with a merge commit
git stash / git stash pop        # park unfinished changes, bring them back
git revert <commit>              # a new commit that undoes an old one: safe on shared branches
git reset --hard <commit>        # move the branch back and throw changes away: never on shared branches
git reflog                       # every place HEAD has been: how you rescue "lost" commits
```

**Merge or rebase?** A merge keeps history exactly as it happened, with a merge commit. A rebase rewrites your branch's commits on top of the new base, so history is a straight line. Rule: rebase your own unpushed branch freely; never rebase a branch others have pulled.

### 5.3 Exercise ⏳ Pending

1. In a practice repo, make two branches that change the same line. Merge them and resolve the **conflict** (Git marks it with `<<<<<<<`, `=======` and `>>>>>>>`).
2. Do it again with a rebase instead, and compare `git log --graph` for both.
3. Commit something by mistake, push it, and undo it with `git revert`.
4. "Lose" a commit with `git reset --hard`, then get it back with `git reflog`.

### Interview questions

**Q: What is the difference between `git merge` and `git rebase`?**

A: Merge joins two branches with a merge commit and keeps the real history. Rebase replays your commits on top of another branch, giving a straight history but new commit IDs. Rebase only branches nobody else uses.

**Q: How do you undo a commit that is already pushed to main?**

A: `git revert <commit>` adds a new commit that reverses it, so nobody's history breaks. `git reset` would rewrite history that others already have.

**Q: What is a branching strategy you'd use for a team?**

A: Trunk-based: short-lived feature branches, a pull request with CI checks for each, merged to main several times a day, with main always deployable. Release branches only when you must support old versions.

## Chapter 6: Docker in depth (days 10–11)

### 6.1 Images, layers and the cache

An **image** is a stack of read-only **layers**, one for each instruction in the Dockerfile. Docker reuses (caches) a layer if its instruction and inputs haven't changed. So put things that change rarely first. The [Docker vs virtual machines topic](/topic/docker-vs-vm/?read) explains containers themselves.

This Dockerfile for a Node.js app is small and rebuilds fast:

```dockerfile
# Stage 1: install dependencies with the full toolchain.
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Stage 2: only what the app needs to run.
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=deps /app/node_modules ./node_modules
COPY . .
USER node
EXPOSE 3000
CMD ["node", "server.js"]
```

- Copying `package.json` before the code means `npm ci` is cached until the dependencies change, so code edits rebuild in seconds.
- `npm ci --omit=dev` installs exactly the lock file, without test tools.
- The two stages (a **multi-stage build**) leave build leftovers behind.
- `USER node` runs the app as a normal user, not root, so a hacked app has fewer rights.
- `CMD ["node", "server.js"]` in this list form makes Node the main process, so it receives `SIGTERM` directly when the container stops.

Add a `.dockerignore` with `node_modules`, `.git` and `.env`, so they never enter the image.

```bash
docker build -t lab-app:1 .
docker images lab-app            # the image and its size
docker history lab-app:1         # each layer and its size
docker run -d -p 8080:3000 --name app lab-app:1   # host port 8080 → container port 3000
docker logs -f app
docker exec -it app sh           # a shell inside the running container
docker inspect app | less        # every detail: IP, mounts, environment
```

### 6.2 Volumes

A container's own files vanish when it is removed. A **volume** keeps data outside the container:

```bash
docker volume create pgdata
docker run -d --name db -e POSTGRES_PASSWORD=devpass -v pgdata:/var/lib/postgresql/data postgres:17
```

### 6.3 Docker Compose

Compose starts several containers together from one file. This one runs the app and PostgreSQL, on one private network where the app reaches the database by the name `db`:

```yaml
# compose.yaml
services:
  app:
    build: .
    ports: ["8080:3000"]
    environment:
      DATABASE_URL: postgres://postgres:devpass@db:5432/postgres
    depends_on:
      db:
        condition: service_healthy
  db:
    image: postgres:17
    environment:
      POSTGRES_PASSWORD: devpass
    volumes: ["pgdata:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "postgres"]
      interval: 5s
      retries: 10
volumes:
  pgdata:
```

`depends_on` with `condition: service_healthy` waits until `pg_isready` says the database accepts connections, not just until its container starts. `devpass` is a throwaway local password; real ones come from a secrets manager.

```bash
docker compose up -d --build
docker compose ps
docker compose logs -f app
docker compose down        # stop and remove containers; add -v to delete the volume too
```

### 6.4 Exercise ⏳ Pending

1. Build your lab app with a one-stage Dockerfile, then with the two-stage one above. Compare sizes with `docker images`.
2. Change one line of code and rebuild: which layers come from the cache?
3. Run the compose file, write a row to PostgreSQL, run `docker compose down` and `up` again: is the row still there? Then try `down -v`.
4. Stop the app container with `docker stop` and check in its logs that it shut down cleanly.

### Interview questions

**Q: How do you make a Docker image smaller and faster to build?**

A: A slim or distroless base image, a multi-stage build, dependency files copied before code so that layer is cached, `npm ci --omit=dev`, a `.dockerignore`, and fewer layers by joining related `RUN` commands.

**Q: What is the difference between `CMD` and `ENTRYPOINT`?**

A: `ENTRYPOINT` is the program the container always runs; `CMD` gives its default arguments, or the default command if there is no entrypoint. Arguments after `docker run image …` replace `CMD` but not `ENTRYPOINT`.

**Q: Where does a container's data go when it is deleted, and how do you keep it?**

A: Its writable layer is deleted with it. Keep data in a volume (`-v name:/path`), a bind mount of a host folder, or outside the container entirely, such as a managed database.

**Q: Your container exits straight after starting. How do you debug it?**

A: `docker ps -a` for its exit code, `docker logs <container>` for the error, and `docker run -it --entrypoint sh image` to look inside. Common causes: the main command finishes at once, a missing environment variable, or the wrong working folder.

## Chapter 7: Your first pipeline (days 12–13)

### 7.1 What CI/CD is

- **CI** (continuous integration): every push runs the tests and builds, so a broken change is caught in minutes.
- **CD** (continuous delivery or deployment): a change that passes is packaged and shipped automatically, all the way to production in continuous deployment.

```mermaid
flowchart TD
  P["git push"] --> T["Install + test"]
  T --> B["Build Docker image"]
  B --> R["Push to registry<br/>tag = commit SHA"]
  R --> D["Deploy<br/>(next month: ECS)"]
```

### 7.2 GitHub Actions

GitHub Actions runs **workflows**: YAML files in `.github/workflows/`. This one tests the app on every push and pull request, and on `main` builds and pushes the image to GitHub's own registry (GHCR, GitHub Container Registry), so you need no cloud account yet:

```yaml
# .github/workflows/ci.yml
name: ci
on:
  push:
    branches: [main]
  pull_request:

jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: npm
      - run: npm ci
      - run: npm test

  image:
    needs: test                       # only if the tests passed
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    permissions:
      contents: read
      packages: write                 # allowed to push to GHCR
    steps:
      - uses: actions/checkout@v4
      - uses: docker/login-action@v3
        with:
          registry: ghcr.io
          username: ${{ github.actor }}
          password: ${{ secrets.GITHUB_TOKEN }}
      - uses: docker/build-push-action@v6
        with:
          push: true
          tags: ghcr.io/${{ github.repository }}:${{ github.sha }}
```

- `on` says when it runs. `jobs` run in parallel unless `needs` orders them.
- `runs-on: ubuntu-latest` gives a fresh Linux machine (a **runner**) for every run.
- `secrets.GITHUB_TOKEN` is a short-lived token GitHub creates for each run. Never paste real keys into the file; put them in the repository's secrets.
- Tagging the image with `github.sha` (the commit's ID) means every image points to exactly one commit, so you can always tell what is running and roll back.

### 7.3 Jenkins, briefly

Many companies still use **Jenkins**, a CI server you run yourself. Its pipelines are a `Jenkinsfile` in one of two styles:

- **Declarative**: a fixed structure (`pipeline`, `agent`, `stages`, `steps`, `post`), checked before it runs, easy to read. The default today.
- **Scripted**: plain Groovy code in a `node` block, with loops and conditions anywhere. More power, easier to break.

```groovy
// Declarative
pipeline {
  agent any
  stages {
    stage('Test')  { steps { sh 'npm ci && npm test' } }
    stage('Image') { steps { sh 'docker build -t lab-app:${GIT_COMMIT} .' } }
  }
  post { failure { echo 'Build failed' } }
}
```

Use declarative, and drop into a `script { }` block inside it only when you need real logic.

### 7.4 Exercise ⏳ Pending

1. Push your lab app with one real test to a new GitHub repository.
2. Add the workflow above. Watch it run in the Actions tab.
3. Break the test on a branch, open a pull request, and see the check fail; fix it and see it pass.
4. Merge, and find your image under the repository's Packages, tagged with the commit SHA.
5. Stretch: protect `main` so a pull request can't merge while the check fails.

### Interview questions

**Q: Explain a CI/CD pipeline you have built, end to end.**

A: Walk it in order: trigger (push or pull request), install and cache dependencies, lint and test, build the image tagged with the commit SHA, scan it, push to a registry, deploy to staging, run smoke tests, then promote to production with a rolling or blue-green deploy and a rollback path. Say where secrets live and how you would know a deploy broke something.

**Q: Declarative vs scripted Jenkins pipelines?**

A: Declarative has a fixed structure that Jenkins validates, so it is readable and safer; scripted is free Groovy code, more flexible but harder to maintain. Use declarative by default, with a `script` block for the rare complex step.

**Q: How do you keep secrets safe in a pipeline?**

A: Store them in the CI system's secret store or a cloud secrets manager, never in the repository. Give each job only the permissions it needs, prefer short-lived credentials (GitHub's OIDC (OpenID Connect) login to AWS instead of stored access keys), and make sure secrets are masked in logs.

**Q: Why tag images with the commit SHA instead of `latest`?**

A: `latest` changes under you, so you can't tell what is running or roll back reliably. A SHA tag is fixed: one tag, one commit, forever.

## Chapter 8: Put it together (day 14)

### 8.1 Review the two weeks

Without notes, explain out loud (or to a friend):

1. How a request from your phone reaches your app in a container: DNS, port, listener, container port.
2. What happens, step by step, between `git push` and an image in the registry.
3. How you would find out why the server is slow, and why a service won't start.

Write a one-page cheat sheet in your own words: that page is your revision for every DevOps interview.

### 8.2 The next month

You already know ECS, ECR, VPCs, subnets, security groups, the ALB and Fargate from work. Build on that, in this order:

1. **Finish your AWS certification course**, one module a day.
2. **Terraform**: rebuild your ECS lab's VPC, cluster and service as code. Read [Terraform basics](/topic/terraform-basics/?read), [modules](/topic/terraform-modules/?read) and [state](/topic/terraform-state/?read) first.
3. **CD to ECS**: extend the Chapter 7 pipeline to push to ECR and update the ECS service. The [ECS deploy topic](/topic/ecs-deploy/?read) has the steps.
4. **Kubernetes**: run the same app on a local cluster (kind or minikube), then EKS (Elastic Kubernetes Service).
5. **Monitoring**: metrics and alerts for it, as in [metrics and monitoring](/topic/metrics-monitoring/?read).

That last state, one app with Terraform, a pipeline, a cluster and monitoring on real AWS, is your flagship resume project.

### Interview questions

**Q: Tell me about your DevOps experience.** (Asked in almost every first round.)

A: Use your real work: the AWS services you used (ECR, ECS on Fargate, VPC, subnets, security groups, ALB), the observability you set up (OpenTelemetry metrics, dashboards and alerts), and your pipelines (GitHub Actions for tests, builds and deploys). Then your flagship project. Be honest that your title was software engineer, and explain that you did the infrastructure work yourself.

**Q: What does a DevOps engineer do day to day?**

A: Builds and maintains the paths from code to production (pipelines, infrastructure as code, clusters), keeps production healthy (monitoring, alerts, on-call, incidents and postmortems), controls cost and security, and makes other developers faster with good tooling and defaults.

## Revision cheat sheet

| Task | Command |
| --- | --- |
| Where am I, what's here | `pwd`, `ls -la` |
| Follow a log | `tail -f file`, `journalctl -u svc -f` |
| Search in files | `grep -rn "text" folder` |
| Find big files | `du -sh /var/* \| sort -h`, `df -h` |
| Permissions | `chmod 600 file`, `chmod +x script`, `chown user:group file` |
| Processes | `ps aux`, `top`, `kill PID`, `kill -9 PID` |
| Services | `systemctl status/start/enable/restart svc` |
| What listens on which port | `ss -tlnp` |
| DNS | `dig +short name` |
| Can I reach the port | `nc -zv host port` |
| HTTP in detail | `curl -v url` |
| Safe script header | `set -euo pipefail` |
| Schedule | `crontab -e` → `*/15 * * * * cmd` |
| Git history | `git log --oneline --graph --all` |
| Undo a pushed commit | `git revert <sha>` |
| Rescue a lost commit | `git reflog` |
| Build, run, look inside | `docker build -t x .`, `docker run -d -p 8080:3000 x`, `docker exec -it c sh` |
| Image layers | `docker history image` |
| Multi-container dev | `docker compose up -d --build`, `docker compose down` |

Three facts to never mix up:

- **Timeout** = dropped on the way (security group, NACL, firewall, route). **Connection refused** = reached the machine, nothing listening.
- **`127.0.0.1`** = only this machine (or this container). **`0.0.0.0`** = every network.
- **`SIGTERM`** = please stop, clean up. **`SIGKILL`** = stop now, no clean-up.
