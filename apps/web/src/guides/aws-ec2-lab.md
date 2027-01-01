# AWS EC2 Hands-On: Key Pairs, SSH, Security Groups, Purchase Options, Instance Types, EBS and Network Protocols

This guide starts from a real first session on AWS, on 1 January 2027: create a **key pair**, launch an **EC2 instance**, connect to it with **SSH**, and use **user data** to install the Apache web server and serve a page. It then goes deep into what that session raised: what a security group is, how you can pay for EC2 (On-Demand, Spot and the rest), which instance type to pick, where an instance keeps its data (EBS network storage vs the physical instance store), and the network protocols underneath it all, down to reading `ss -tlnp`.

> 💡 **How to read this guide**: Everything here is about the real service, marked **☁️ Real AWS**. The session's own commands and their outputs were not recorded, so this guide shows the standard commands for each step and says so. It never invents an output and presents it as yours. Numbers that AWS can change (prices, quotas, warning times) were checked against AWS's documentation on 1 January 2027, and the pages are listed under Sources.

## Lab status at a glance

| # | Exercise | Status |
| --- | --- | --- |
| 1 | Create a key pair | ✅ Done |
| 2 | Launch an EC2 instance | ✅ Done |
| 3 | Connect to it with SSH | ✅ Done |
| 3b | Create a new security group with the instance, with ports 22 and 80 | ✅ Done (see 2.6) |
| 3c | Install Apache (httpd) with user data and serve a basic web page | ✅ Done (see 1.6) |
| 4 | Read the instance's security group, then tighten SSH to your IP only | ⏳ **Pending** |
| 5 | Run a web server, open port 80, and find it in `ss -tlnp` | ⏳ **Pending** |
| 6 | Compare On-Demand and Spot prices for your instance type | ⏳ **Pending** |
| 6b | Look up your instance's type, its vCPUs and memory, and its CPU credit balance in CloudWatch | ⏳ **Pending** |
| 6c | Find the instance's EBS root volume, its type (gp3?) and DeleteOnTermination; take a snapshot | ⏳ **Pending** |
| 7 | Stop or terminate the instance so it stops costing money | ⏳ **Pending** (do this after every practice session) |

The whole path of an SSH connection, from your laptop to the instance:

```mermaid
flowchart LR
  L["Your laptop: ssh -i key.pem"] -->|"internet, TCP port 22"| IGW["Internet gateway"]
  IGW --> RT["Route table of the public subnet"]
  RT --> NACL["Network ACL (subnet firewall)"]
  NACL --> SG["Security group (instance firewall): is port 22 from your IP allowed?"]
  SG --> EC2["EC2 instance: sshd checks your key against ~/.ssh/authorized_keys"]
```

## Chapter 1: EC2, key pairs and SSH

### 1.1 What EC2 is

**EC2 (Amazon Elastic Compute Cloud)** rents you virtual servers, called **instances**, by the second. You choose:

- an **AMI (Amazon Machine Image)**: the disk image it starts from, such as Amazon Linux or Ubuntu;
- an **instance type**: its size, such as `t3.micro` (2 vCPU, 1 GiB of memory; see Chapter 4). A **vCPU (virtual CPU)** is one thread of a real processor core;
- a **VPC (Virtual Private Cloud)** and **subnet**: the private network it lives in, see the [AWS VPC topic](/?topic=aws-vpc&read);
- a **security group**: its firewall (Chapter 2);
- a **key pair**: how you log in (below);
- a **purchase option**: how you pay (Chapter 3).

Without EC2 you would buy a physical server, wait days for it, and pay for it even when idle. With EC2 you start one in about a minute and stop paying when you stop it (the disk still costs a little while it exists).

### 1.2 What a key pair is

A **key pair** is two linked keys, a kind of lock and key for logging in:

- the **public key**, which AWS puts on the instance at first boot, in `~/.ssh/authorized_keys` of the default user;
- the **private key**, the `.pem` file you download **once**. AWS does not keep a copy, so if you lose it, you cannot log in with it again.

When you connect, the server sends a challenge that only the matching private key can answer. Your private key never travels over the network. This is safer than a password, which can be guessed or stolen in transit. AWS lets you choose an **RSA** or an **ED25519** key type; ED25519 keys are shorter and faster.

### 1.3 Connecting with SSH

**SSH (Secure Shell)** is a protocol for logging in to another machine over an encrypted connection, on TCP port 22. These are the standard commands for the step you did; your own session's commands were not recorded:

```bash
chmod 400 my-key.pem                                # only you may read the private key
ssh -i my-key.pem ec2-user@13.233.45.67             # Amazon Linux: user ec2-user
ssh -i my-key.pem ubuntu@13.233.45.67               # Ubuntu: user ubuntu
```

`chmod 400` matters: SSH refuses a private key that other users can read, with the error `UNPROTECTED PRIVATE KEY FILE!`. `-i` says which key file to use. The part before `@` is the user, and it depends on the AMI: `ec2-user` for Amazon Linux, `ubuntu` for Ubuntu. `13.233.45.67` stands for your instance's **public IPv4 address**, from the EC2 console; it is an example, not a real server.

A public IP address changes when you stop and start the instance. An **Elastic IP** is a fixed one you can attach. AWS charges by the hour for every public IPv4 address, in use or not, so release Elastic IPs you no longer need.

To avoid typing the options each time, add an entry to `~/.ssh/config` on your laptop:

```text
Host my-ec2
    HostName 13.233.45.67
    User ec2-user
    IdentityFile ~/keys/my-key.pem
```

Then `ssh my-ec2` is enough.

### 1.4 When SSH fails

| What you see | What it means | What to check |
| --- | --- | --- |
| `Connection timed out` | Packets are dropped on the way | The security group allows 22 from your IP; the instance has a public IP; the subnet routes `0.0.0.0/0` to an internet gateway; the NACL allows it |
| `Connection refused` | You reached the machine, but nothing listens on 22 | `sshd` is not running, or the instance is still booting |
| `Permission denied (publickey)` | SSH works, but the key or user is wrong | The user name for the AMI, the right `.pem` file, and `chmod 400` on it |
| `UNPROTECTED PRIVATE KEY FILE!` | Your key file is readable by others | `chmod 400 my-key.pem` |

Two ways to log in without opening port 22 at all: **EC2 Instance Connect** (a browser window in the console that pushes a short-lived key) and **Session Manager** (part of AWS Systems Manager; needs an IAM role on the instance). Both are good habits for real servers.

### 1.5 SSH in depth

**What SSH is.** SSH (Secure Shell) is a protocol, and a set of programs, for working on another computer over an untrusted network as if you sat at it. It encrypts everything: your commands, their output, passwords and files. It replaced older tools such as Telnet, which sent everything, passwords included, as plain text.

**How it works underneath**, when you run `ssh -i my-key.pem ec2-user@13.233.45.67`:

1. Your **SSH client** (`ssh`) opens a TCP connection to port 22, where the **SSH server** (`sshd`, the SSH daemon) listens.
2. The two agree on encryption, and the server proves who it is with its **host key**. The first time, your client asks `Are you sure you want to continue connecting (yes/no)?` and saves the server's fingerprint in `~/.ssh/known_hosts`. Next time, if the fingerprint has changed, it warns you loudly, because someone may be pretending to be the server.
3. You prove who you are: with **key authentication**, the server checks that your private key matches a public key in the user's `~/.ssh/authorized_keys`. (Password login is usually turned off on EC2.)
4. You get a shell on the server, and every byte between you is encrypted.

**The commands and options you will use:**

| Command | What it does |
| --- | --- |
| `ssh -i my-key.pem ec2-user@HOST` | Log in with a specific private key (`-i` = identity file) |
| `ssh -p 2222 user@HOST` | Connect to another port than 22 (`-p` = port) |
| `ssh -v user@HOST` | Verbose: prints each step, the first thing to run when a login fails (`-vv`, `-vvv` for more) |
| `ssh user@HOST 'df -h'` | Run one command on the server and come back |
| `ssh -L 8080:localhost:80 user@HOST` | **Local port forwarding**: `localhost:8080` on your laptop reaches port 80 on the server, through the encrypted connection |
| `ssh -L 5432:mydb.abc.ap-south-1.rds.amazonaws.com:5432 ec2-user@HOST` | Reach a private database through the instance (a "jump" to a private resource) |
| `ssh -R 9000:localhost:3000 user@HOST` | **Remote forwarding**: port 9000 on the server reaches port 3000 on your laptop |
| `ssh -J ec2-user@BASTION ec2-user@10.0.2.15` | **Jump host**: go through a public **bastion** (a small server in a public subnet) to a server in a private subnet |
| `ssh -N -f -L …` | Forward a port only (`-N` no shell) and go to the background (`-f`) |
| `ssh-keygen -t ed25519 -C "himanshu laptop"` | Make a new key pair in `~/.ssh/` (`id_ed25519` private, `id_ed25519.pub` public) |
| `ssh-keygen -y -f my-key.pem > my-key.pub` | Get the public key back from a private key |
| `ssh-copy-id -i ~/.ssh/id_ed25519.pub user@HOST` | Add your public key to the server's `authorized_keys` |
| `ssh-keygen -R 13.233.45.67` | Remove an old fingerprint from `known_hosts`, for example after a new instance got the same IP |
| `scp -i my-key.pem app.tar.gz ec2-user@HOST:/tmp/` | Copy a file to the server over SSH (swap the two to download) |
| `rsync -avz -e "ssh -i my-key.pem" ./site/ ec2-user@HOST:/var/www/site/` | Copy only what changed, over SSH |
| `sftp -i my-key.pem ec2-user@HOST` | An interactive file-transfer session over SSH |
| `eval "$(ssh-agent)"` then `ssh-add my-key.pem` | Keep the key loaded for this terminal, so you don't type `-i` each time |
| `exit` or Ctrl+D | Leave the server |

**Important files:**

| File | Where | What it holds |
| --- | --- | --- |
| `~/.ssh/config` | Your laptop | Short names and options per server (see 1.3) |
| `~/.ssh/known_hosts` | Your laptop | Fingerprints of servers you trust |
| `~/.ssh/id_ed25519`, `.pem` files | Your laptop | Private keys: `chmod 400` or `600`, never share |
| `~/.ssh/authorized_keys` | The server | Public keys allowed to log in as that user (`chmod 600`; `~/.ssh` is `700`) |
| `/etc/ssh/sshd_config` | The server | The SSH server's settings |
| `/var/log/auth.log` (Ubuntu), `/var/log/secure` (Amazon Linux) | The server | Who logged in, and failed attempts |

**Hardening a server** (in `/etc/ssh/sshd_config`, then `sudo systemctl reload sshd`, or `ssh` on Ubuntu): `PermitRootLogin no` (no direct root login), `PasswordAuthentication no` (keys only), and `AllowUsers ec2-user` (only named users). Keep your current session open while you test the change in a second terminal, so a mistake cannot lock you out.

### 1.6 User data: install Apache on first boot

Recorded on 1 January 2027 (from what was said, not from the console): **user data** was used to install **httpd**, the Apache web server, so the instance served a basic web page. The exact script was not recorded, so below is the standard one for Amazon Linux 2023, explained line by line.

**What user data is.** When you launch an instance, you can paste a script into **Advanced details → User data**. **cloud-init**, the setup program that runs when a cloud Linux server boots, runs it for you. From AWS's documentation:

- It runs **once, at the first boot** of the instance, by default. Stopping and starting, or rebooting, does not run it again.
- Shell scripts run **as root**, so don't put `sudo` in them.
- It is limited to **16 KB**, before base64 encoding.
- Its output goes to **`/var/log/cloud-init-output.log`**, which is the first place to look when something didn't install.

Without user data, you would SSH in and type the same commands on every new server, by hand. With it, every instance, including ones an Auto Scaling group starts at 3 a.m., configures itself.

**The script** (Amazon Linux 2023; the first line must be `#!/bin/bash`):

```bash
#!/bin/bash
dnf update -y
dnf install -y httpd
systemctl enable --now httpd
echo "<h1>Hello from $(hostname -f)</h1>" > /var/www/html/index.html
```

Line by line: `#!/bin/bash` tells cloud-init this is a shell script (the shebang, see the Linux guide). `dnf update -y` installs the latest package updates, with `-y` answering yes for you, since nobody is there to type. `dnf install -y httpd` installs Apache; on Amazon Linux its package and service are called `httpd`. `systemctl enable --now httpd` starts the web server now and at every boot. The `echo` writes a page into `/var/www/html/`, the folder Apache serves; `$(hostname -f)` puts the server's name in it, which is handy later to see which instance behind a load balancer answered.

On Ubuntu the names differ: `apt-get update && apt-get install -y apache2`, the service is `apache2`, and the folder is the same `/var/www/html/`. AWS's own shell example uses the older `yum` and `service httpd start` commands of Amazon Linux 2; on Amazon Linux 2023, `dnf` and `systemctl` are the current ones.

**Checking it worked:**

1. Allow inbound TCP **80** in the security group (the session's group already has it, see 2.6).
2. Open `http://<public IP>` in a browser, with **http**, not https: nothing listens on 443. Or from your laptop: `curl http://<public IP>`.
3. If it doesn't load, SSH in and check, in order: `sudo tail -50 /var/log/cloud-init-output.log` (did the script fail?), `systemctl status httpd` (is it running?), `sudo ss -tlnp | grep :80` (is it listening on port 80?), then `curl localhost` (does it answer on the machine itself?). If `curl localhost` works but the browser times out, the problem is the network: the security group, the public IP or the route table.

**Seeing the user data of an instance:** from your laptop, `aws ec2 describe-instance-attribute --instance-id i-1234567890abcdef0 --attribute userData --output text --query "UserData.Value" | base64 --decode` (AWS's documented command; the ID is an example). From inside, it is in the instance metadata at `http://169.254.169.254/latest/user-data` (with an IMDSv2 token, as in 3.2).

> ⚠️ **Never put secrets in user data.** Anyone who can read the instance's attributes, and any program on the instance, can read it back, and AWS notes the script is not deleted after it runs (it stays under `/var/lib/cloud/instances/`). Give the instance an IAM role and fetch secrets from Secrets Manager or Parameter Store when the script runs. Also delete those leftover scripts before you make an AMI from the instance.

> ⚠️ **Editing user data later does nothing by itself.** It runs at first boot only, so a changed script needs a new instance (or a launch template version for an Auto Scaling group). For anything bigger than a few commands, bake an AMI, or use Ansible or Systems Manager.

### Interview questions

**Q: What is a key pair in EC2, and what happens if you lose the private key?**

A: It is a public key that AWS places on the instance and a private key (the `.pem` file) that you keep. SSH proves you own the private key without sending it. AWS does not store the private key, so if you lose it, you cannot use it again. Get back in another way (Session Manager, EC2 Instance Connect, or detach the disk, attach it to another instance and add a new public key to `authorized_keys`), then add a new key.

**Q: SSH to your instance says "Connection timed out". What do you check, in order?**

A: It is a network problem, not a key problem. Check the instance is running and has a public IP, the security group allows TCP 22 from my IP, the subnet's route table sends `0.0.0.0/0` to an internet gateway, and the NACL allows 22 in and the return ports out. "Connection refused" would mean I reached the machine but `sshd` is not listening.

**Q: Why `chmod 400` on the `.pem` file?**

A: SSH refuses to use a private key that other users on the machine can read, because anyone who reads it can log in as you. `400` means only the owner can read it, and nobody can write it.

**Q: What is SSH, and how does key-based login work?**

A: SSH (Secure Shell) gives an encrypted remote shell, usually on TCP port 22. The client connects to `sshd`, checks the server's host key against `known_hosts`, then proves the user's identity: the server has the public key in `~/.ssh/authorized_keys`, and the client proves it holds the matching private key by signing a challenge, so the private key never leaves the laptop. Then every command and output is encrypted.

**Q: How do you reach a database in a private subnet from your laptop?**

A: Through a host that can reach it, with SSH port forwarding: `ssh -i key.pem -L 5432:<database address>:5432 ec2-user@<bastion>`, then connect to `localhost:5432`. Or use `ssh -J` to hop through a bastion to a private server. Session Manager port forwarding does the same without opening port 22.

**Q: What does `ssh -v` help with?**

A: It prints each step of the connection: which key files are tried, which authentication methods the server offers, and where it fails. It tells you quickly whether the problem is the network, the host key, the user name or the key.

**Q: What is EC2 user data, and when does it run?**

A: A script (or cloud-init configuration) given at launch that cloud-init runs as root on the instance's first boot only, by default. It is used to install and start software, such as `dnf install -y httpd` and `systemctl enable --now httpd`, so every new instance sets itself up. It is limited to 16 KB, its output is in `/var/log/cloud-init-output.log`, and it must not hold secrets.

**Q: Your user data installed Apache, but the page doesn't load. How do you debug it?**

A: From the outside in: is port 80 allowed in the security group and am I using `http://`, then SSH in and read `/var/log/cloud-init-output.log` for errors, check `systemctl status httpd` and `sudo ss -tlnp` for port 80, and `curl localhost`. If it answers locally but not from outside, it is the network path; if not even locally, it is the script or the service.

## Chapter 2: Security groups

### 2.1 What a security group is

A **security group** is a virtual firewall around an instance (strictly, around its network interface). It decides which traffic may come **in** (inbound rules) and go **out** (outbound rules). Without one, anything on the internet could try every port on your server.

Each rule says: a **protocol** (TCP, UDP, ICMP or all), a **port range** (22, or 8000–8100), and a **source** for inbound or a **destination** for outbound: an IP range in **CIDR** notation, or another security group.

**CIDR (Classless Inter-Domain Routing)** writes a range of addresses as an address and a size: `203.0.113.7/32` is exactly one address (32 of 32 bits fixed), `10.0.0.0/16` is 65,536 addresses, and `0.0.0.0/0` means every IPv4 address on the internet.

### 2.2 How it behaves

☁️ Real AWS, from AWS's documentation:

- **Stateful.** If a request is allowed in, its reply is allowed out automatically, whatever the outbound rules say, and the same the other way round. You never add a rule for "the reply".
- **Allow rules only.** There are no deny rules. Anything not allowed is dropped.
- **Default outbound: allow all.** A new security group lets all traffic out and, until you add rules, nothing in.
- **Several groups add up.** An instance can have several security groups; their rules are combined into one set, and traffic allowed by any of them gets through.
- **Changes apply automatically** to every resource using the group. You don't restart the instance.
- **A group can be the source.** A rule can say "port 5432 from the security group `app-sg`". It then allows every instance in that group, even new ones that join later with new IP addresses.

Quotas checked on 1 January 2027: 60 inbound and 60 outbound rules per security group, 5 security groups per network interface (can be raised to 16), and 2,500 security groups per Region (can be raised).

### 2.3 A worked example: a web app with a database

One request: a user opens `https://shop.example.com`. Each arrow must be allowed by the security group at its end:

| Step | From → to | Port | Allowed by |
| --- | --- | --- | --- |
| 1 | The user (anywhere) → load balancer | TCP 443 | `alb-sg` inbound: 443 from `0.0.0.0/0` |
| 2 | Load balancer → app instance | TCP 8080 | `app-sg` inbound: 8080 from `alb-sg` |
| 3 | App instance → database | TCP 5432 | `db-sg` inbound: 5432 from `app-sg` |
| 4 | Replies back along the same path | random ports | Nothing: security groups are stateful |
| 5 | You → app instance, to debug | TCP 22 | `app-sg` inbound: 22 from `203.0.113.7/32` (your IP only), or no rule at all if you use Session Manager |

The database is never reachable from the internet, and the app only from the load balancer. This is **least privilege**: each part gets only the access it needs.

### 2.4 Security groups vs network ACLs

A **network ACL (NACL, network access control list)** is a second firewall, around a whole subnet.

| | Security group | Network ACL |
| --- | --- | --- |
| Protects | One instance (its network interface) | A whole subnet |
| Remembers connections | Yes, stateful: replies are allowed | No, stateless: replies need their own rule |
| Rules | Allow only | Allow and deny, checked in number order |
| Default | New group: nothing in, all out | Default NACL: everything allowed |
| Typical use | Almost all access control | Blocking an address range for a subnet |

Because NACLs are stateless, a reply from your server goes to the client's random **ephemeral port** (1024–65535), and a NACL must allow that range outbound, or replies are silently dropped.

### 2.5 Mistakes to avoid

> ⚠️ **SSH open to the world.** `22` from `0.0.0.0/0` invites password-guessing bots within minutes. Allow only your IP (`/32`), or use Session Manager and open nothing.

> ⚠️ **Database open to the world.** Never allow 3306 or 5432 from `0.0.0.0/0`. Use the app's security group as the source.

> ⚠️ **"Timed out" after you changed the app's port.** If the app now listens on 8080, the security group must allow 8080, and the app must listen on `0.0.0.0`, not only `127.0.0.1` (check with `ss -tlnp`, Chapter 6).

> ⚠️ **Ping does not answer.** `ping` uses ICMP, not TCP. A security group that allows only TCP ports will drop it; add an ICMP rule if you want ping to work.

### 2.6 The security group from this session

Recorded on 1 January 2027 (from what was said, not from the console): a new security group was created with the instance, with two rules, **port 22** for SSH and **port 80**, described as "for the internet access".

(Flagged, not changed: port 80 in an **inbound** rule lets other people reach a web server on the instance over HTTP. It is not what gives the instance internet access. Outbound traffic, such as `sudo dnf update` or `curl` downloading packages, is already allowed by the group's default outbound rule, which allows all traffic. Two things to check in the console, exercise 4: that the port 22 rule's source is **My IP** (`/32`) rather than `0.0.0.0/0`, and that port 80 is only open while you really run a web server.)

### Interview questions

**Q: What is a security group?**

A: A stateful, allow-only virtual firewall attached to an instance's network interface. Inbound rules say which protocol, port and source may come in; outbound rules say what may go out. By default a new group lets nothing in and everything out. Replies to allowed traffic are allowed automatically.

**Q: What is the difference between a security group and a NACL?**

A: A security group protects an instance, is stateful and has only allow rules. A NACL protects a subnet, is stateless (return traffic needs its own rule, usually ports 1024–65535) and has numbered allow and deny rules checked in order. Most access control is done with security groups; NACLs add a subnet-wide layer, for example to block an address range.

**Q: How would you let only your app servers reach the database?**

A: Give the database security group one inbound rule: TCP 5432 (or 3306) with the **app servers' security group** as the source, not an IP range. Every instance in that group is allowed, including new ones from Auto Scaling, and nothing else is.

**Q: You added an inbound rule for port 80, but the site still does not load. What next?**

A: Check the app is really listening on port 80 on `0.0.0.0` (`ss -tlnp`), that the instance's firewall (ufw or iptables) isn't blocking it, that the NACL allows 80 in and the ephemeral ports out, and that the subnet routes to an internet gateway. "Refused" points at the app; "timed out" points at the network.

## Chapter 3: How you pay: EC2 purchase options

### 3.1 The options

AWS lists seven purchasing options (checked on 1 January 2027). The discounts are AWS's own "up to" figures, compared with On-Demand:

| Option | How it works | Discount | Best for |
| --- | --- | --- | --- |
| **On-Demand** | Pay by the second (minimum 60 seconds) for Linux, Windows and Ubuntu instances; no commitment | None: the reference price | Learning, short jobs, unpredictable load |
| **Savings Plans** | Commit to spend a fixed amount per hour (in US dollars) for 1 or 3 years; usage up to that amount is cheaper | Up to 72% | Steady use that may change instance type or Region |
| **Reserved Instances** | Commit to a specific instance configuration (type, Region) for 1 or 3 years | Up to 72% (Standard), up to 66% (Convertible) | Steady use of the same instance type |
| **Spot Instances** | Use AWS's spare capacity; AWS can take it back with a 2-minute warning | Up to 90% | Work that can be stopped and restarted |
| **Dedicated Hosts** | A whole physical server just for you | Lets you reuse software licences priced per socket or per core | Licence rules, compliance |
| **Dedicated Instances** | Your instances run on hardware no other customer uses, billed by the hour | Costs more | Rules that forbid sharing hardware |
| **Capacity Reservations** | Keep capacity for an instance type in one Availability Zone, so a launch never fails for lack of capacity | None by itself; you pay On-Demand rates whether you use it or not | Must-launch events, disaster recovery |

Reserved Instances can be paid **All Upfront**, **Partial Upfront** or **No Upfront** (monthly); paying more upfront gives a bigger discount. **Standard** ones can change Availability Zone and (on Linux) size; **Convertible** ones can also change instance family and operating system, for a smaller discount.

### 3.2 Spot Instances in depth

**Spot Instances** are EC2 capacity AWS is not using right now, sold cheap. The catch: when AWS needs it back, it **interrupts** your instance: it stops, hibernates or terminates it.

☁️ Real AWS: AWS sends an **interruption notice two minutes before** it stops or terminates a Spot Instance. You can read it in two ways:

- **In the instance metadata**, from inside the instance. The metadata service lives at the special address `169.254.169.254`. This is the command from AWS's documentation (IMDSv2, version 2 of the instance metadata service, which needs a token first):

```bash
TOKEN=`curl -X PUT "http://169.254.169.254/latest/api/token" -H "X-aws-ec2-metadata-token-ttl-seconds: 21600"` \
    && curl -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/spot/instance-action
```

  When an interruption is coming, it returns JSON such as `{"action": "terminate", "time": "2017-09-18T08:22:00Z"}` (AWS's documented example). When nothing is pending, it returns HTTP 404. AWS suggests checking every 5 seconds, and says notices are sent "on a best effort basis".
- **As an EventBridge event**, named "EC2 Spot Instance Interruption Warning", which can start a Lambda function or notify you.

In those two minutes, a well-built app stops taking new work, finishes or saves what it is doing, and leaves the load balancer.

A worked example, with made-up round numbers to show the idea (look up real prices for your Region in the console): if an instance costs $0.10 an hour On-Demand, the top Spot discount of 90% would make it $0.01. For a batch job that needs 100 instance-hours, that is $10 On-Demand vs $1 on Spot. If interruptions make you redo 20% of the work, Spot costs about $1.20: still far cheaper.

**Good for Spot:** batch jobs, CI build runners, data processing, rendering, test environments, stateless web servers in an Auto Scaling group that also has some On-Demand instances.

**Bad for Spot:** a single database, anything that holds data only on the instance, long jobs that cannot save progress.

**Making Spot reliable:** allow several instance types and Availability Zones, so AWS can find spare capacity somewhere; mix Spot with On-Demand in an Auto Scaling group; and handle the 2-minute notice.

### 3.3 How to choose

- **Just learning, or unsure?** On-Demand, and stop or terminate the instance when you finish.
- **Runs all day, every day, for a year or more?** A Savings Plan (flexible) or Reserved Instances (same type).
- **Can be interrupted?** Spot.
- **A licence or a rule says "your own hardware"?** Dedicated Hosts or Dedicated Instances.
- **Must be able to launch at a certain time, whatever happens?** A Capacity Reservation.

A common real mix: Savings Plans for the steady base of servers, Spot for batch and extra capacity, and On-Demand for the rest.

> ⚠️ **Stopped is not free.** A stopped instance costs no compute, but its EBS disk (Elastic Block Store, its virtual hard disk), any Elastic IP, and snapshots still cost money. Terminate practice instances you don't need, and set a budget alert in the Billing console.

### Interview questions

**Q: What are the EC2 purchase options?**

A: On-Demand (pay by the second, no commitment), Savings Plans (commit to an hourly spend for 1 or 3 years, up to 72% off), Reserved Instances (commit to an instance configuration for 1 or 3 years, up to 72% off), Spot (spare capacity, up to 90% off, can be interrupted with 2 minutes' notice), Dedicated Hosts, Dedicated Instances, and Capacity Reservations.

**Q: What is a Spot Instance, and how do you use it safely?**

A: Spare EC2 capacity at a large discount that AWS can take back. AWS gives a 2-minute notice, in the instance metadata (`spot/instance-action`) and as an EventBridge event. Use Spot for work that can restart: batch jobs, CI runners, stateless web servers. Spread across several instance types and zones, mix with On-Demand, and drain or save work when the notice comes.

**Q: Savings Plans or Reserved Instances?**

A: Both give up to 72% for a 1- or 3-year commitment. Reserved Instances commit to an instance configuration; Savings Plans commit to an amount of spend per hour and apply across instance types (and, for Compute Savings Plans, Regions and services such as Fargate). Choose Savings Plans when the fleet may change, and Reserved Instances when it is fixed.

**Q: Your company wants to cut its EC2 bill. What do you look at?**

A: First, waste: idle or oversized instances (right-sizing), forgotten instances, disks and Elastic IPs. Then cover the steady base with Savings Plans, move interruptible work to Spot, and turn off dev and test environments at night.

## Chapter 4: EC2 instance types

### 4.1 Reading an instance type's name

An **instance type** is the size and kind of virtual machine: how many vCPUs, how much memory, what processor, and what extras. Every name follows one pattern, shown here with `m7g.xlarge`:

| Part | In `m7g.xlarge` | Meaning |
| --- | --- | --- |
| Series (family) | `m` | What it is built for: `m` is general purpose |
| Generation | `7` | Higher is newer, and usually better value |
| Options | `g` | Extra letters: `g` means an AWS Graviton (Arm) processor |
| Size | `xlarge` | After the dot: `nano`, `micro`, `small`, `medium`, `large`, `xlarge`, `2xlarge`… or `metal` for the whole physical server |

In most families, each size up doubles the vCPUs and memory. In the M family, a `large` has 2 vCPU and 8 GiB, an `xlarge` 4 vCPU and 16 GiB, and a `2xlarge` 8 vCPU and 32 GiB. Price doubles the same way.

The option letters you will see most (from AWS's naming page): `g` AWS Graviton, `a` AMD, `i` Intel, `d` local instance store disks, `n` extra network and EBS speed, `e` extra memory or storage, `z` high CPU frequency, `flex` a cheaper flexible variant. So `c7gn` is compute optimized, generation 7, Graviton, with extra networking.

### 4.2 The families

| Category | Series letters | Balance | Use it for |
| --- | --- | --- | --- |
| **General purpose** | `M`, `T` (burstable) | Balanced CPU and memory (M: 1 vCPU to 4 GiB) | Web and app servers, small databases, most things when unsure |
| **Compute optimized** | `C` | More CPU per GiB (1 vCPU to 2 GiB) | Batch processing, video encoding, game servers, CPU-heavy APIs |
| **Memory optimized** | `R`, `X`, `U`, `Z` | More memory per vCPU (R: 1 vCPU to 8 GiB; X and U much more) | Databases, in-memory caches such as Redis, big data in memory |
| **Storage optimized** | `I`, `D`, `Im`, `Is` | Fast local disks (instance store) | High-speed databases, search indexes, data warehouses |
| **Accelerated computing** | `P`, `G`, `Inf`, `Trn`, `F`, `VT` | GPUs or custom chips | `P` and `Trn` AI training, `G` graphics, `Inf` AI inference, `F` FPGAs, `VT` video transcoding |
| **High performance computing** | `Hpc` | Many cores and fast networking between machines | Scientific simulations, weather models |

The CPU-to-memory ratios are the usual ones for the current generations; check any exact type in the console's **Instance types** page or with `aws ec2 describe-instance-types --instance-types m7g.large`.

### 4.3 Burstable instances: T and CPU credits

**T instances** (`t3`, `t3a`, `t4g`, the older `t2`) are cheap because they don't give you the full CPU all the time. They give a **baseline** share and let you **burst** above it by spending **CPU credits**.

- **One CPU credit** is one vCPU at 100% for one minute (or at 50% for two minutes).
- Credits are **earned** every hour at the baseline rate, and spent whenever you use more than the baseline.
- A `t3.micro` has 2 vCPU and earns 12 credits an hour. Its baseline is 10% per vCPU: 12 credits ÷ 2 vCPU ÷ 60 minutes = 0.1.

What happens when credits run out depends on the **credit mode**:

- **Standard**: the instance slowly drops to the baseline and cannot burst until it earns more. The default for T2.
- **Unlimited**: it keeps bursting, and if its average CPU over 24 hours is above the baseline, AWS charges a flat extra rate per vCPU-hour. The default for T3, T3a and T4g.

So a `t3.micro` that sits at 100% CPU all day is not cheap: in unlimited mode it runs up extra charges, and in standard mode it crawls. Watch `CPUCreditBalance` in CloudWatch. T instances suit work that is mostly idle with short spikes, like a small website, a dev server or a learning instance. For steady load, use M or C.

### 4.4 Graviton (Arm) instances

Types with `g` (`t4g`, `m7g`, `c7g`, `r7g`) use **AWS Graviton**, Amazon's own Arm processors. They usually cost less than the same size on Intel or AMD. The catch: software must be built for **arm64**. Most Linux packages, languages and official Docker images are, but an image built only for amd64 (x86-64) fails with `exec format error`. Build multi-platform images in CI (`docker buildx build --platform linux/amd64,linux/arm64`).

### 4.5 How to choose

1. Start with **general purpose** (`t3`/`t4g` for spiky and small, `m7g` or `m7i` for steady) unless you know better.
2. Watch it for a week in CloudWatch: CPU, memory (needs the CloudWatch agent), network.
3. CPU always high and memory low → move to **C**. Memory tight → move to **R**. Both low → a **smaller size** (this is **right-sizing**, the cheapest saving there is).
4. Need local, very fast disk → **I** or a type with `d`. Need a GPU → **G** or **P**.
5. Prefer the newest generation and Graviton where your software runs on Arm.

Changing type is simple for EBS-backed instances: stop the instance, **Actions → Instance settings → Change instance type**, start it again. The public IP changes unless you use an Elastic IP.

### Interview questions

**Q: What are the EC2 instance families?**

A: General purpose (M, and T for burstable), compute optimized (C), memory optimized (R, X), storage optimized (I, D), accelerated computing (P and G with GPUs, Inf and Trn with AWS's AI chips) and HPC (Hpc). I start with general purpose and move to C, R or I when monitoring shows CPU, memory or disk is the limit.

**Q: What does `m7g.xlarge` mean?**

A: Series `m` (general purpose), generation `7`, option `g` (Graviton Arm processor), size `xlarge` (4 vCPU and 16 GiB in the M family). Each size up doubles vCPUs, memory and price.

**Q: What are burstable instances, and when are they a bad choice?**

A: T instances earn CPU credits at a baseline (10% per vCPU for a `t3.micro`) and spend them to burst above it. They are cheap for spiky, mostly idle work. For steady high CPU they are bad: in standard mode they are throttled to the baseline when credits run out, and in unlimited mode (the default for T3 and T4g) they are charged extra. Use M or C then.

**Q: Why might an app fail on a Graviton instance?**

A: Graviton is Arm (arm64). A binary or Docker image built only for amd64 fails with `exec format error`. The fix is to build for arm64 too, for example a multi-platform image with `docker buildx`.

## Chapter 5: Storage: EBS and instance store

### 5.1 Three kinds of storage on AWS

| Kind | AWS service | What you get | Like |
| --- | --- | --- | --- |
| **Block storage** | **EBS** (Elastic Block Store) | A raw disk for one instance; you put a filesystem on it | A hard disk or SSD in a PC |
| **File storage** | **EFS** (Elastic File System) | A shared folder many instances mount at once (NFS, the Network File System protocol) | A network drive in an office |
| **Object storage** | **S3** (Simple Storage Service) | Files ("objects") read and written over HTTP with an API | Google Drive for programs |

**Block** means the operating system reads and writes the disk in fixed-size blocks at any position, which is what filesystems and databases need.

### 5.2 What EBS is, and how it works underneath

An **EBS volume** is a virtual disk that lives **on AWS's storage servers, not inside the machine** that runs your instance. Your instance reaches it over AWS's network; the operating system sees an ordinary disk, such as `/dev/nvme1n1`. This is what **network storage** means.

Because the disk is separate from the host:

- **Data survives a stop.** Stop the instance and start it again (often on a different physical host) and the volume comes back with it.
- **You can move it**: detach a volume and attach it to another instance in the same Availability Zone, for example to rescue the disk of an instance you can no longer log in to.
- **It is copied for you**: AWS replicates each volume inside its Availability Zone, so one failed physical drive doesn't lose your data.
- **You can change it live**: grow the size, change the type or raise the speed while it is in use (Elastic Volumes).
- **You can snapshot it** (5.4).

The limits of that design:

- **One Availability Zone.** A volume can attach only to instances in its own AZ. To move it to another AZ or Region, snapshot it and create a new volume from the snapshot.
- **Usually one instance at a time.** Only io1 and io2 support Multi-Attach, and then only for software built to share a disk.
- **A little network latency**, which local disks don't have.
- **Root volume deleted on terminate.** By default the root volume has `DeleteOnTermination` set, so terminating the instance deletes it. Extra data volumes are kept unless you set it.

### 5.3 Instance store: the physical disk

An **instance store** is different: disks **physically attached to the host computer** your instance runs on. They are very fast (no network in between) and included in the price of types that have them (names with `d`, such as `m7gd`, and the `I` family). But they are **temporary**. From AWS's documentation:

| Event | Instance store data |
| --- | --- |
| Reboot | Persists |
| Stop, hibernate or terminate | Does **not** persist: every block is cryptographically erased |
| The physical disk fails | The data on it is lost |

So instance store is for **caches, buffers, scratch space and copies** you can rebuild, never for the only copy of anything.

| | EBS (network) | Instance store (physical) |
| --- | --- | --- |
| Where it lives | Storage servers in the same AZ | Inside the host computer |
| After a stop | Data kept | Data erased |
| Move to another instance | Detach and attach (same AZ) | Not possible |
| Snapshots | Yes, to S3 | No |
| Speed | Fast; set by volume type and size | Fastest, lowest latency |
| Cost | Paid per GB-month (and for extra IOPS on some types) | Included with the instance type |
| Use for | Root disks, databases, anything you keep | Cache, temporary files, data copied from elsewhere |

### 5.4 EBS volume types

Checked against AWS's documentation on 1 January 2027. **IOPS** (input/output operations per second) measures how many small reads and writes a disk does each second; **throughput** (MiB/s) measures how much data per second it moves.

| Type | Disk | Size | Max IOPS | Max throughput | Use it for |
| --- | --- | --- | --- | --- | --- |
| **gp3** | SSD | 1 GiB – 64 TiB | 80,000 | 2,000 MiB/s | The default: root disks, most apps and databases |
| gp2 | SSD | 1 GiB – 16 TiB | 16,000 | 250 MiB/s | Older default; move to gp3 |
| **io2** (Block Express) | SSD | 4 GiB – 64 TiB | 256,000 | 4,000 MiB/s | Critical databases; 99.999% durability |
| io1 | SSD | 4 GiB – 16 TiB | 64,000 | 1,000 MiB/s | Older provisioned-IOPS type |
| **st1** | HDD | 125 GiB – 16 TiB | 500 | 500 MiB/s | Big sequential reads: logs, data processing |
| **sc1** | HDD | 125 GiB – 16 TiB | 250 | 250 MiB/s | Cold data read rarely, the cheapest |

**gp3 vs gp2, worked example.** gp3 always includes a baseline of **3,000 IOPS and 125 MiB/s**, whatever its size, and you can pay for more (up to 500 IOPS per GiB). gp2's speed grows with size: **3 IOPS per GiB**, at least 100, at most 16,000 (reached at 5,334 GiB). A 100 GiB gp2 volume gets 100 × 3 = **300 IOPS** baseline (it can burst to 3,000 for a while on I/O credits); a 100 GiB gp3 volume gets **3,000 IOPS**, ten times more, and gp3 usually costs less per GB. That is why gp3 is the default choice, and gp2 volumes can be changed to gp3 live.

### 5.5 Snapshots

A **snapshot** is a backup of a volume at one moment, stored by AWS in S3 (you don't see it in your buckets). Snapshots are **incremental**: the first copies the used blocks, and each later one stores only the blocks that changed, so daily snapshots stay cheap.

From a snapshot you can create a new volume, in any AZ of the Region; copy it to another Region (disaster recovery); or make an **AMI** (Amazon Machine Image) to launch identical instances. **Amazon Data Lifecycle Manager** or **AWS Backup** take and delete them on a schedule.

For a consistent snapshot of a busy database, pause writes or use the database's own backup; otherwise the snapshot is like pulling the power cable mid-write.

### 5.6 Using a new volume

These are the standard commands for attaching an extra, empty data volume to a Linux instance; they were not run in this session. Create the volume in the **same AZ**, attach it in the console, then on the instance:

```bash
lsblk                              # find the new disk, e.g. nvme1n1, with no mount point
sudo file -s /dev/nvme1n1          # "data" means empty: no filesystem yet
sudo mkfs -t xfs /dev/nvme1n1      # make a filesystem (erases the disk: only on a NEW volume)
sudo mkdir /data
sudo mount /dev/nvme1n1 /data
df -h /data                        # check its size
sudo blkid /dev/nvme1n1            # get its UUID for /etc/fstab
```

To mount it at every boot, add a line to `/etc/fstab` using the UUID (device names like `nvme1n1` can change between boots), with `nofail` so the instance still boots if the volume is missing:

```text
UUID=<the UUID from blkid>  /data  xfs  defaults,nofail  0  2
```

Test it with `sudo umount /data && sudo mount -a`: an error here is much better than an instance that doesn't boot.

**Growing a full disk:** change the volume's size in the console (**Modify volume**), then grow the partition and the filesystem on the instance, for example `sudo growpart /dev/nvme0n1 1` and then `sudo xfs_growfs -d /` (XFS, used by Amazon Linux) or `sudo resize2fs /dev/nvme0n1p1` (ext4, used by Ubuntu). You can grow a volume but never shrink it.

> ⚠️ **Encryption**: turn on EBS encryption by default for your account in each Region (EC2 → Settings). Encrypted volumes use KMS keys (AWS Key Management Service), cost nothing extra, and their snapshots are encrypted too.

### Interview questions

**Q: What is EBS, and how is it different from instance store?**

A: EBS is network block storage: a virtual disk on AWS's storage servers that the instance reaches over the network. It survives stops, can be detached and attached to another instance in the same AZ, can be resized and snapshotted, and is replicated inside its AZ. Instance store is the host's physical local disk: faster and included in the price, but erased when the instance stops, hibernates or terminates. I keep data on EBS and use instance store only for caches and scratch space.

**Q: Can you attach an EBS volume to an instance in another Availability Zone?**

A: No, a volume works only in its own AZ. Take a snapshot, create a new volume from it in the other AZ (or copy the snapshot to another Region first), and attach that.

**Q: gp2 or gp3?**

A: gp3. It gives 3,000 IOPS and 125 MiB/s at any size, lets you buy more IOPS and throughput separately from size, and usually costs less per GB. gp2's IOPS grow with size at 3 per GiB, so a 100 GiB gp2 volume has only 300 baseline IOPS. You can change gp2 to gp3 live.

**Q: What happens to the EBS volumes when you terminate an instance?**

A: The root volume is deleted by default (`DeleteOnTermination` is true for it); extra volumes attached later are kept by default. Check the flag before terminating anything that holds data, and keep snapshots.

**Q: The disk on your instance is full. What do you do?**

A: Free space first if it is logs or old files (`du -sh /var/* | sort -h`). If it really needs more, modify the EBS volume to a larger size (no downtime), then grow the partition with `growpart` and the filesystem with `xfs_growfs` or `resize2fs`. Then add an alarm on disk use so it doesn't surprise you again.

## Chapter 6: Network protocols

### 6.1 Layers, in one paragraph

Networks are described in **layers**, each using the one below. The [OSI model topic](/?topic=osi-model&read) goes through all seven. The four you use daily: the **network layer** moves packets between machines by IP address (IP, Internet Protocol); the **transport layer** gets data to the right program on that machine, by **port number** (TCP or UDP); **TLS (Transport Layer Security)** encrypts what rides on top; and the **application layer** is the protocol the program speaks (HTTP, SSH, DNS).

A **port** is a number from 0 to 65535 that says which program on a machine a connection is for. One server can run a web server on 443 and SSH on 22 at the same IP address.

### 6.2 TCP

**TCP (Transmission Control Protocol)** gives a reliable, ordered stream of bytes between two programs. It:

1. **Connects first**, with the three-way handshake: the client sends `SYN`, the server answers `SYN-ACK`, the client sends `ACK`. Then data flows.
2. **Numbers every byte** and asks for lost pieces again, so the receiver gets everything, in order.
3. **Slows down** when the network or the receiver is overloaded (flow and congestion control).
4. **Closes politely** with `FIN` and `ACK`, or abruptly with `RST` (reset).

The handshake explains two errors from Chapter 1. If the `SYN` gets no answer (a firewall dropped it), you wait, then get **timed out**. If the machine answers the `SYN` with `RST`, because nothing listens on that port, you get **connection refused** at once.

The cost: the handshake adds one round trip before any data, and a lost packet holds up everything after it until it is sent again.

### 6.3 UDP

**UDP (User Datagram Protocol)** sends single messages (datagrams) with no connection, no ordering and no resending. It is faster and simpler, and the program decides what to do about loss. It suits DNS lookups (one small question, one small answer), video and voice calls (a late packet is useless), games and metrics.

| | TCP | UDP |
| --- | --- | --- |
| Connection | Yes: handshake first | No |
| Delivery | Guaranteed, in order | Best effort: may be lost, duplicated, reordered |
| Speed | Slower to start, steady | Fast, no setup |
| Used by | HTTP/1.1 and HTTP/2, SSH, databases, email | DNS, video calls, games, NTP; also QUIC (HTTP/3), which adds its own reliability on top |

### 6.4 Protocols and their ports

| Protocol | Full name | Port | Transport | What it does |
| --- | --- | --- | --- | --- |
| SSH | Secure Shell | 22 | TCP | Encrypted remote login; `scp` and `rsync` use it too |
| HTTP | Hypertext Transfer Protocol | 80 | TCP | Web pages and APIs, not encrypted |
| HTTPS | HTTP over TLS | 443 | TCP (HTTP/3: UDP) | The same, encrypted and checked with a certificate |
| DNS | Domain Name System | 53 | UDP (TCP for big answers) | Turns names like `example.com` into IP addresses |
| SMTP | Simple Mail Transfer Protocol | 25, 587 | TCP | Sends email; AWS limits port 25 on EC2 by default |
| FTP | File Transfer Protocol | 20, 21 | TCP | Old, unencrypted file transfer; use SFTP (over SSH) instead |
| NTP | Network Time Protocol | 123 | UDP | Keeps clocks in sync |
| RDP | Remote Desktop Protocol | 3389 | TCP | Remote desktop on Windows servers |
| MySQL / PostgreSQL | | 3306 / 5432 | TCP | Database connections |
| ICMP | Internet Control Message Protocol | no ports | its own protocol | Error and test messages: `ping` and `traceroute` |
| DHCP | Dynamic Host Configuration Protocol | 67, 68 | UDP | Gives a machine its IP address when it joins a network |

Ports 0–1023 are **well-known ports**; on Linux only root may listen on them, which is why apps often listen on 3000 or 8080 and a load balancer or Nginx takes 80 and 443.

### 6.5 TLS and HTTPS

**TLS (Transport Layer Security)** encrypts a TCP connection and proves the server is who it claims to be. After the TCP handshake, a **TLS handshake** runs: the server sends its **certificate** (its public key, signed by a **certificate authority** your browser trusts), the two sides agree on a secret key, and from then on everything is encrypted. HTTPS is simply HTTP inside TLS. On AWS, the **ACM (AWS Certificate Manager)** gives free certificates for load balancers, so the load balancer does the TLS work ("TLS termination") and talks to your instances over the private network.

### 6.6 Reading `ss -tlnp`

`ss` (socket statistics) lists network connections and listening ports; it replaced the older `netstat`. `ss -tlnp` is the one command to answer "what is listening on this machine, and which program is it?":

| Flag | Meaning |
| --- | --- |
| `-t` | TCP sockets only (use `-u` for UDP) |
| `-l` | Only **listening** sockets: programs waiting for connections |
| `-n` | Show numbers (`22`, `0.0.0.0`) instead of names (`ssh`), which is faster and clearer |
| `-p` | Show the **process** (program name and PID) that owns each socket; needs `sudo` to see other users' programs |

So run `sudo ss -tlnp`. Its columns are `State`, `Recv-Q`, `Send-Q`, `Local Address:Port`, `Peer Address:Port` and `Process`. This guide's workspace could not run `ss`, so the line below is an **illustration of the format, not recorded output**:

```text
State   Recv-Q  Send-Q  Local Address:Port  Peer Address:Port  Process
LISTEN  0       128     0.0.0.0:22          0.0.0.0:*          users:(("sshd",pid=812,fd=3))
```

Read it like this: `LISTEN` means waiting for connections; `0.0.0.0:22` means port 22 on **every** network interface; `0.0.0.0:*` means a connection may come from anywhere; and `sshd`, process 812, owns it.

The local address is the most useful part:

- `0.0.0.0:8080` (or `*:8080`, or `[::]:8080` for IPv6): reachable from other machines, if the firewalls allow.
- `127.0.0.1:8080`: **only from the same machine**. If your app shows this, no security group rule will make it reachable: start it bound to `0.0.0.0`.
- No line for the port at all: nothing is listening; the app is not running or uses another port.

Related commands:

```bash
sudo ss -tlnp | grep 8080     # is anything on port 8080?
sudo ss -ulnp                 # listening UDP ports
ss -tn                        # current TCP connections (not just listening)
sudo lsof -i :8080            # the same question, asked another way
curl -v http://localhost:8080 # does the app answer on the machine itself?
nc -zv 13.233.45.67 22        # from your laptop: can I reach port 22?
```

### Interview questions

**Q: What is the difference between TCP and UDP?**

A: TCP opens a connection with a three-way handshake and gives reliable, ordered delivery, resending what is lost, at the cost of some delay. UDP sends independent messages with no connection and no guarantees, so it is faster and simpler. HTTP, SSH and databases use TCP; DNS, video calls and games use UDP.

**Q: Explain the TCP three-way handshake.**

A: The client sends `SYN`, the server replies `SYN-ACK`, the client sends `ACK`, and then data can flow. It is why a firewall that drops `SYN` gives a timeout, while a closed port answers with `RST` and gives "connection refused".

**Q: What does `ss -tlnp` show?**

A: Every TCP port a program is listening on, with numeric addresses and the program's name and PID: `-t` TCP, `-l` listening, `-n` numeric, `-p` process. I check whether the app listens on `0.0.0.0` (reachable from outside) or only `127.0.0.1` (local only).

**Q: Which ports do you need to know?**

A: 22 SSH, 80 HTTP, 443 HTTPS, 53 DNS (UDP, and TCP for big answers), 25 and 587 SMTP, 123 NTP, 3306 MySQL, 5432 PostgreSQL, 6379 Redis, 3389 RDP, and that ping is ICMP, with no port.

**Q: What happens when you type `https://example.com` in a browser?**

A: DNS turns the name into an IP address (usually over UDP 53). The browser opens a TCP connection to port 443 with the three-way handshake, then a TLS handshake checks the certificate and agrees on encryption keys. Then it sends an HTTP request inside TLS, and the server answers. On AWS, the load balancer usually handles TLS, then forwards the request to an instance its security group allows.

## Revision cheat sheet

| I want to… | Command or setting |
| --- | --- |
| Set up a server at first boot | User data: `#!/bin/bash`, `dnf install -y httpd`, `systemctl enable --now httpd` |
| See why user data failed | `sudo tail -50 /var/log/cloud-init-output.log` |
| Protect my private key | `chmod 400 my-key.pem` |
| Debug a failing SSH login | `ssh -v -i my-key.pem ec2-user@<IP>` |
| Reach a private port through SSH | `ssh -L 8080:localhost:80 ec2-user@<IP>` |
| Hop through a bastion | `ssh -J ec2-user@<bastion> ec2-user@<private IP>` |
| Make my own key pair | `ssh-keygen -t ed25519` |
| Log in to an instance | `ssh -i my-key.pem ec2-user@<public IP>` (`ubuntu@` on Ubuntu) |
| Allow SSH only from me | Inbound TCP 22 from `<my IP>/32` |
| Let only the app reach the database | DB group inbound 5432 from the **app's security group** |
| Know the difference | Security group: instance, stateful, allow only. NACL: subnet, stateless, allow and deny |
| Pay the least for interruptible work | Spot: up to 90% off, 2-minute warning |
| Pay less for steady work | Savings Plans or Reserved Instances: up to 72% off, 1 or 3 years |
| See the Spot warning | `…/latest/meta-data/spot/instance-action` (404 = none coming) |
| Read an instance type | `m7g.xlarge` = general purpose, gen 7, Graviton, 4 vCPU |
| Know T instances | Cheap with CPU credits; bad for steady 100% CPU |
| Pick a default disk | gp3: 3,000 IOPS and 125 MiB/s at any size |
| Remember EBS vs instance store | EBS survives a stop (same AZ only); instance store is erased on stop |
| Find and mount a new disk | `lsblk`, `sudo mkfs -t xfs /dev/nvme1n1`, `sudo mount … /data` |
| Grow a full disk | Modify volume, then `sudo growpart …` and `sudo xfs_growfs -d /` |
| See what listens | `sudo ss -tlnp` (`-u` for UDP) |
| Tell network from app problems | Timed out = dropped on the way; refused = nothing listening |
| Remember the key ports | 22 SSH, 80 HTTP, 443 HTTPS, 53 DNS, 5432 PostgreSQL, 3306 MySQL |

## Related topics

- [AWS VPC](/?topic=aws-vpc&read): subnets, route tables, gateways and NACLs.
- [OSI model](/?topic=osi-model&read): the seven layers behind Chapter 6.
- [AWS basics](/?topic=aws-basics&read): Regions, accounts and the **shared responsibility model** (who patches your EC2 instance: you).
- [AWS IAM](/?topic=aws-iam&read): users, roles and policies.
- [Application Load Balancer](/?topic=aws-alb&read): the front door in the Chapter 2 example.
- [Scaling on AWS](/?topic=scaling-aws&read): Auto Scaling groups, where Spot and On-Demand mix.

## Sources

Checked on 1 January 2027:

- [Run commands when you launch an EC2 instance with user data input](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/user-data.html) (first boot only, as root, 16 KB, the log file)
- [Amazon EC2 instance purchasing options](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-purchasing-options.html)
- [Amazon EC2 pricing](https://aws.amazon.com/ec2/pricing/) (Spot up to 90%, Savings Plans up to 72%, per-second billing with a 60-second minimum)
- [Amazon EC2 Reserved Instances pricing](https://aws.amazon.com/ec2/pricing/reserved-instances/) (up to 72% Standard, 66% Convertible)
- [Spot Instance interruption notices](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/spot-instance-termination-notices.html)
- [Security groups for your VPC](https://docs.aws.amazon.com/vpc/latest/userguide/vpc-security-groups.html) and [security group rules](https://docs.aws.amazon.com/vpc/latest/userguide/security-group-rules.html)
- [Amazon VPC quotas](https://docs.aws.amazon.com/vpc/latest/userguide/amazon-vpc-limits.html)
- [Amazon EC2 instance type naming conventions](https://docs.aws.amazon.com/ec2/latest/instancetypes/instance-type-names.html)
- [Key concepts for burstable performance instances](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/burstable-credits-baseline-concepts.html) (credits, baseline, default modes)
- [Amazon EBS volume types](https://docs.aws.amazon.com/ebs/latest/userguide/ebs-volume-types.html) and [General Purpose SSD volumes](https://docs.aws.amazon.com/ebs/latest/userguide/general-purpose.html)
- [Data persistence for instance store volumes](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-store-lifetime.html)
