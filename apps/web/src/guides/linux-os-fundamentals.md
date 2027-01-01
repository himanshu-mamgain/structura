# Linux and Operating System Fundamentals for DevOps

This guide is built from study notes written on 25 December 2026, the first day of the [DevOps foundations plan](/?guide=devops-foundations). It covers what sits under every command a DevOps engineer types: the hardware, the operating system and its kernel, Unix, GNU and Linux distributions, the terminal and the shell, the file system and permissions, processes and threads, memory, and services. Every command is kept exactly as it was in the notes. Where this guide adds something that wasn't in the notes, such as a diagram, an explanation or a warning, it says so.

> 💡 **How to read this guide**: Each chapter explains one idea, then lists its commands, then ends with interview questions and answers. The notes recorded commands and what they do, not their output, so no output is shown here: run the commands yourself and read your own. The practice exercise at the end is **⏳ Pending** until you have run it.

## Study status at a glance

| # | Chapter | Status |
| --- | --- | --- |
| 1 | Hardware, operating systems and the kernel | ✅ Studied (25 Dec 2026) |
| 2 | Unix, GNU, Linux and distributions | ✅ Studied |
| 3 | Terminal, shell and Bash | ✅ Studied (3.4 shell variables, 3.5 debugging and 3.6 metacharacters, added 1 Jan 2027) |
| 4 | The file system and moving around | ✅ Studied |
| 5 | Files, users and permissions | ✅ Studied |
| 6 | Processes, threads, CPU and scheduling | ✅ Studied (6.9, process states, added 1 Jan 2027) |
| 7 | Memory: virtual memory, paging, swap and OOM | ✅ Studied |
| 8 | Services: systemd, systemctl, Nginx and cron | ✅ Studied (8.3, cron, added 1 Jan 2027) |
| 9 | Command reference | ✅ Studied (9.6, disk usage, added 1 Jan 2027) |
| 10 | Shell scripting | ✅ Studied (added 1 Jan 2027) |
| 11 | Practice exercise | ⏳ **Pending** |

The whole picture, from your keyboard down to the hardware (a diagram added for this guide):

```mermaid
flowchart TD
  U["You type: ls -la"] --> T["Terminal emulator<br/>(the window)"]
  T --> S["Shell: Bash<br/>reads and interprets the command"]
  S --> P["Program: ls<br/>(GNU Coreutils)"]
  P -->|"system calls"| K["Linux kernel<br/>processes, memory, files, devices, network"]
  K --> H["Hardware<br/>CPU, RAM, SSD/HDD, network card"]
```

## Chapter 1: Hardware, operating systems and the kernel

### 1.1 The hardware

A computer contains physical components such as:

- **CPU (central processing unit, the processor)**: executes program instructions and performs calculations.
- **RAM (random access memory)**: fast, temporary working memory used by running programs.
- **SSD/HDD (solid-state drive / hard disk drive)**: persistent storage for the operating system, applications and files.
- **Network interface**: sends and receives network data.
- **Keyboard, mouse and monitor**: input/output devices.

### 1.2 What an operating system is

An **operating system (OS)** is system software that manages computer resources and provides an environment in which applications can run. It coordinates access to the CPU, memory, storage, devices, files and network.

Example: when Chrome starts, the OS loads the program, creates a process, manages its memory and schedules its threads for CPU time. The browser uses OS services to access files and the network.

Examples of operating systems include Windows, macOS, Linux distributions, Android and iOS.

### 1.3 Hardware makers are not OS makers

An important distinction from the notes:

- Intel is a semiconductor company that makes processors.
- Intel Core i5 is a family of Intel processors, not an operating system.
- Microsoft makes Windows; Intel does not make Windows.
- A CPU is hardware. Windows and Linux are software.

A computer can use an Intel or AMD CPU with Windows or Linux. The processor manufacturer and operating system are separate choices. (Added example: an HP Pavilion with an AMD Ryzen 5 CPU can run Windows or Ubuntu; changing the OS doesn't change the processor.)

### 1.4 The kernel

The **kernel** is the core part of an operating system. It manages key resources and provides services to programs. Its responsibilities include:

- Process and thread scheduling.
- Memory management.
- Device and hardware management.
- Filesystem operations.
- Networking.
- Access control and other security mechanisms.

Applications generally request OS services through **system calls**: fixed entry points into the kernel, such as "open this file" or "send this data". The kernel performs or coordinates the privileged operations. Programs can't touch the hardware directly; they ask the kernel.

### Interview questions

**Q: What is an operating system?**

A: System software that manages the computer's resources (CPU, memory, storage, devices, files and network) and gives applications an environment to run in. When you start a program, the OS loads it, creates a process, gives it memory and schedules it on the CPU.

**Q: What is the kernel, and how does a program use it?**

A: The kernel is the core of the OS: it schedules processes and threads, manages memory, devices, files and networking, and enforces access control. Programs ask it for these services through system calls, because only the kernel may perform privileged operations on the hardware.

**Q: Is Intel Core i5 an operating system?**

A: No. It's a family of Intel processors: hardware. Windows and Linux are operating systems: software. The CPU maker and the OS are separate choices.

## Chapter 2: Unix, GNU, Linux and distributions

### 2.1 Unix

**Unix** is an operating-system family that originated at AT&T Bell Labs in the 1970s. Unix popularised ideas such as multiuser operation, multitasking, hierarchical filesystems, permissions and powerful command-line tools.

Linux follows many Unix design principles and is commonly described as **Unix-like**. Linux is not simply another name for Unix, and the Linux kernel is not the original Unix kernel.

### 2.2 Linux

Linux technically refers to the open-source kernel created by Linus Torvalds, first released in 1991. In everyday conversation, people often say "Linux" to mean a complete operating system built around the Linux kernel, such as Ubuntu.

### 2.3 Windows

Windows is an operating system developed by Microsoft. Modern Windows versions use the Windows NT kernel. Windows and Linux both manage hardware, processes, memory, files and networking, but they have different kernels, system architecture, tools and administration conventions.

### 2.4 GNU

**GNU** stands for "GNU's Not Unix." It is a free-software project started by Richard Stallman in 1983. The project developed many tools commonly used in Linux distributions. Examples include:

- **Bash**: a command-line shell.
- **GNU Coreutils**: utilities such as `ls`, `cp`, `mv`, `rm` and `cat`.
- **GCC** (GNU Compiler Collection): a compiler collection.
- **GDB** (GNU Debugger): a debugger.
- **GNU Make**: a build automation tool.

GNU is not the Linux kernel. It provides many user-space tools and utilities. (**User space** is everything that runs outside the kernel: your programs and these tools.)

### 2.5 Linux distributions

A **Linux distribution (distro)** is a packaged operating system built around the Linux kernel. A distribution combines the kernel with system tools, libraries, package management, services, configuration and often a desktop environment and applications.

Ubuntu is a Linux distribution. Other examples include Debian, Fedora, Red Hat Enterprise Linux (RHEL) and Arch Linux.

Some relationships:

- Ubuntu is based on Debian.
- Fedora is a community distribution sponsored by Red Hat; it is not simply another name for RHEL.
- RHEL is an enterprise-focused distribution.
- Different distributions can use different Linux kernel versions and configurations. They all use the Linux kernel family, but they do not necessarily run the same exact kernel version.

A simplified picture of a complete distribution, for example Ubuntu:

```mermaid
flowchart TD
  subgraph D["Complete distribution, for example Ubuntu"]
    direction TB
    G["Optional desktop environment and applications"]
    P["Package manager (Ubuntu uses APT)"]
    I["Init/service management and other system services (systemd)"]
    L["System libraries and utilities (many GNU components)"]
    K["Linux kernel"]
    G ~~~ P ~~~ I ~~~ L ~~~ K
  end
```

The components work together; this is a conceptual grouping, not a strict execution sequence.

How the three distros you'll meet most compare (added from an earlier question on 25 Dec):

| | Debian | Ubuntu | Fedora |
| --- | --- | --- | --- |
| Made by | A volunteer community | Canonical, based on Debian | A community sponsored by Red Hat |
| Release pace | Slow, about every 2 years | Every 6 months; LTS (long-term support) every 2 years, 5 years of support | Every 6 months, about 13 months of support |
| Package tool | `apt` (`.deb` packages) | `apt`, plus `snap` | `dnf` (`.rpm` packages) |
| Family | Debian | Debian | Red Hat (RHEL, Rocky, close to Amazon Linux) |

### 2.6 Ubuntu

Ubuntu is a Linux distribution developed by Canonical. It includes the Linux kernel, system utilities, libraries, package management and other software. Desktop editions also include a graphical desktop environment.

Ubuntu is not the Linux kernel itself. The kernel is one important component of Ubuntu.

Useful commands to identify the distribution and kernel:

```bash
cat /etc/os-release   # Shows information about the Linux distribution.
uname -r              # Shows the running Linux kernel release/version.
uname -a              # Shows broader kernel and system information.
```

### Interview questions

**Q: What is the difference between Linux and Ubuntu?**

A: Linux is the kernel, created by Linus Torvalds in 1991. Ubuntu is a full distribution built around that kernel: GNU tools and libraries, systemd, the APT package manager and, on desktops, a graphical environment. `uname -r` shows the kernel version; `cat /etc/os-release` shows the distribution.

**Q: Is Linux Unix?**

A: No. Linux is Unix-like: it follows Unix ideas (multiple users, multitasking, one file tree, permissions, small command-line tools), but its kernel was written separately and isn't the original Unix code.

**Q: What does GNU have to do with Linux?**

A: GNU, started by Richard Stallman in 1983, wrote many of the tools a Linux system uses: Bash, Coreutils (`ls`, `cp`, `cat`), GCC, GDB and Make. Linux supplies the kernel; GNU supplies much of the user space.

**Q: Why might two servers both "running Linux" behave differently?**

A: They can be different distributions (Ubuntu vs RHEL) with different package managers, configuration paths and default tools, and different kernel versions and settings. Always check `cat /etc/os-release` and `uname -r` first.

## Chapter 3: Terminal, shell and Bash

### 3.1 Three different things

- A **terminal emulator** is an application/window that lets you interact with a shell by typing commands and viewing text output. The terminal is the interface; it is not itself the shell.
- A **shell** is a program that reads commands, interprets shell syntax and starts programs. Examples include Bash, Zsh, Fish and Dash.
- **Bash** means "Bourne Again SHell." It is a shell developed by the GNU project. Bash supports command execution, variables, conditions, loops, functions, pipes, redirection and shell scripts.

Example Bash script:

```bash
#!/bin/bash
name="Himanshu"
echo "Hello $name"
```

The first line, `#!/bin/bash`, is the **shebang**: it tells the system which program should run the file. `name="Himanshu"` sets a variable (no spaces around `=`), and `$name` reads it.

### 3.2 What happens when you type a command

1. The terminal passes the input to the shell.
2. The shell interprets the command and its arguments.
3. The shell runs a built-in command or starts an external program.
4. The program may request services from the OS/kernel through system calls.
5. Output is sent back to the terminal.

Example: for `ls`, Bash typically finds and runs the `ls` executable (commonly provided by GNU Coreutils on Ubuntu). The `ls` program asks the OS for directory information and prints the result.

### 3.3 Built-ins and external programs

Not every command is an external program:

- `cd` is usually a shell built-in because it must change the shell's own current directory.
- `mkdir` and `touch` are normally external programs on Ubuntu.

(Added: `type cd` and `type mkdir` show which is which. A separate program couldn't run `cd` for you, because a child process can't change its parent shell's directory.)

### 3.4 Types of variables in shell scripts

From the notes of 1 January 2027: in Bash scripting, variables are used to store data such as strings, numbers, command outputs, file paths and process information. There are several types of variables used in shell scripting.

#### 1. User-defined variables

Variables created by the programmer.

```bash
#!/bin/bash

NAME="Himanshu"
AGE=25
CITY="Delhi"

echo "$NAME"
echo "$AGE"
echo "$CITY"
```

Important rules:

- No spaces around `=`.
- Variable names are case-sensitive.
- Use `$` to access a variable.
- Prefer uppercase names for configuration variables (a convention, not a requirement).

```bash
NAME="Himanshu"    # Correct
NAME = "Himanshu"  # Incorrect
```

(Added: with spaces, Bash reads `NAME = "Himanshu"` as a command named `NAME` with two arguments, so you get `NAME: command not found`. Bash stores every value as text; `AGE=25` is the string "25" until you do maths with it, as in `$((AGE + 1))`.)

#### 2. Environment variables

These variables are available to the shell and are inherited by child processes.

Examples:

| Variable | Purpose |
| --- | --- |
| `$HOME` | User's home directory |
| `$USER` | Current username |
| `$PATH` | Executable search paths |
| `$PWD` | Current working directory |
| `$SHELL` | User's login shell |
| `$LANG` | Language and locale settings |
| `$HOSTNAME` | System hostname (commonly available) |

Example:

```bash
echo "$HOME"
echo "$USER"
echo "$PATH"
```

You can create an environment variable using `export`:

```bash
export APP_ENV="production"
```

Now child processes can inherit `APP_ENV`.

(Added: `env` or `printenv` lists the environment. A variable set without `export` is a plain **shell variable**: this shell sees it, but scripts and programs it starts do not. `$HOSTNAME` is set by Bash itself and is not always exported, which is why the notes say "commonly available". To set a variable for one command only, put it in front: `APP_ENV=production ./start.sh`. To keep one after you log out, add the `export` line to `~/.bashrc`, then run `source ~/.bashrc` or open a new terminal.)

#### 3. Special variables (added)

The notes stop at two types. Bash also sets these for you; interviewers ask about them most, because every script uses them.

| Variable | What it holds | Example |
| --- | --- | --- |
| `$0` | The script's name | `./deploy.sh` |
| `$1`, `$2` … | The first, second … argument | `./deploy.sh prod` gives `$1` = `prod` |
| `$#` | How many arguments | `2` for `./deploy.sh prod v1.4` |
| `"$@"` | All arguments, each kept separate | Pass them on: `other.sh "$@"` |
| `$?` | The exit code of the last command: `0` means success | `grep -q ERROR app.log; echo $?` |
| `$$` | This shell's process ID (PID) | A unique temp file: `/tmp/job.$$` |
| `$!` | The PID of the last command started in the background | `sleep 100 & echo $!` |

#### 4. Other kinds worth knowing (added)

- **Local variables** live only inside a function: `local count=0`. Without `local`, a variable set in a function changes the whole script.
- **Read-only variables** (constants) cannot be changed: `readonly MAX_RETRIES=3`. Changing it later gives an error.
- **Command substitution** stores a command's output: `TODAY=$(date +%F)` puts a date such as `2027-01-01` into `TODAY`.
- **Arrays** hold a list: `SERVERS=("web1" "web2")`, read with `"${SERVERS[0]}"`, or all of them with `"${SERVERS[@]}"`.
- **Default values**: `"${1:-dev}"` uses the first argument, or `dev` if there is none.

> ⚠️ Always put variables in double quotes: `"$FILE"`, not `$FILE`. Without quotes, a value with a space (`my report.txt`) is split into two words, and `rm $FILE` tries to delete two files.

### 3.5 Debugging shell scripts

From the notes of 1 January 2027, two methods:

1. The first method is to put a debug command in the shell script program to output or display the error or bugs in the program.
2. The second method is to use `set -x` to debug the script.

(Added. One small fix, flagged: the notes had `set –x` with a long dash. Bash needs a plain hyphen, `-x`; a long dash is a common copy-paste mistake from web pages and documents, and Bash rejects it.)

**Method 1: print what is happening.** Add `echo` lines that show the values you are unsure of. Send them to standard error (`>&2`), so they do not mix with the script's real output:

```bash
echo "DEBUG: DIR=$DIR, files found: $(ls "$DIR" | wc -l)" >&2
```

**Method 2: trace every command with `set -x`.** Bash then prints each command, after expanding its variables, just before running it, marked with `+`. That shows you the real values, not the ones you expected:

```bash
#!/bin/bash
set -x        # turn tracing on from here
DIR="/var/log/app"
find "$DIR" -type f -mtime +10
set +x        # turn it off again
```

You can also trace a whole script without editing it: `bash -x script.sh`. To show the line number of each traced command, run `PS4='+ line $LINENO: ' bash -x script.sh`.

**More tools that catch bugs early:**

| Command | What it does |
| --- | --- |
| `bash -n script.sh` | Checks the syntax without running anything, such as a missing `fi` or `done` |
| `set -e` | Stops the script at the first command that fails, instead of carrying on |
| `set -u` | Stops when a variable is used but never set, such as a typo in a name |
| `set -o pipefail` | Makes a pipeline fail when any command in it fails, not only the last one |
| `shellcheck script.sh` | A linter: it finds unquoted variables, wrong tests and many other common bugs (`sudo apt install shellcheck`) |
| `echo $?` | Shows the exit code of the last command: `0` means success |
| `trap 'echo "failed at line $LINENO" >&2' ERR` | Prints the line where a command failed |

Most scripts start with `set -euo pipefail` to turn on the three safety switches together.

### 3.6 Metacharacters

From the notes of 1 January 2027: a metacharacter is a special character in a shell command or data field that gives information about other characters. For example, to list all files beginning with the character `s`, use `ls s*`.

(Added: a metacharacter is a character the **shell** treats as an instruction, not as plain text. The shell acts on it *before* the command runs. In `ls s*`, Bash replaces `s*` with the matching names, such as `ls script.sh setup.txt`, so `ls` never sees the `*`.)

| Metacharacter | Meaning | Example |
| --- | --- | --- |
| `*` | Any number of any characters | `ls *.log` |
| `?` | Exactly one character | `ls file?.txt` matches `file1.txt`, not `file10.txt` |
| `[ ]` | One character from a set or range | `ls file[1-3].txt` |
| `$` | Read a variable, or a command's output | `echo $HOME`, `echo $(date)` |
| `\|` | Pipe one command's output into the next | `ps aux \| grep nginx` |
| `>` `>>` `<` | Redirect output (replace, append) or input | `ls > list.txt` |
| `;` `&&` `\|\|` | Run commands one after another, only if the first worked, only if it failed | `make && ./app` |
| `&` | Run in the background | `sleep 60 &` |
| `~` | Your home folder | `cd ~` |
| `#` | A comment: the rest of the line is ignored | `# backup step` |
| `' '` `" "` `\` | Quoting: switch the other metacharacters off | see below |

**Quoting turns metacharacters back into plain text.** Single quotes switch off everything: `echo '$HOME *'` prints `$HOME *`. Double quotes still allow `$` and `$( )`, but stop `*` and spaces: `echo "$HOME *"` prints `/home/himanshu *`. A backslash switches off one character: `rm file\*.txt` deletes the file literally named `file*.txt`.

> ⚠️ If nothing matches, Bash passes the pattern on unchanged: with no `.log` files, `ls *.log` says `ls: cannot access '*.log': No such file or directory`. And `rm *` in the wrong folder deletes everything in it, so run `ls` with the same pattern first.

Metacharacters in the shell are not the same as in `grep` regular expressions. In the shell, `*` means "any characters"; in a regular expression, it means "the previous character, any number of times". Quote grep patterns so the shell leaves them alone: `grep 'err.*timeout' app.log`.

### Interview questions

**Q: What is the difference between a terminal and a shell?**

A: The terminal is the window that shows text and takes your typing. The shell is the program inside it that interprets commands and starts programs. Bash, Zsh and Fish are shells; GNOME Terminal is a terminal.

**Q: Why is `cd` a shell built-in?**

A: It must change the shell's own current directory. An external program runs as a separate process and can only change its own directory, which would vanish as soon as it exited.

**Q: What happens when you run `ls`?**

A: The terminal hands the line to Bash; Bash parses it, finds the `ls` executable and starts it as a process; `ls` asks the kernel for the directory's contents through system calls; the output goes back to the terminal.

**Q: What are the various types of variables used in shell scripting?**

A: User-defined variables, which you create yourself (`NAME="Himanshu"`, no spaces around `=`, read with `$NAME`). Environment variables, which are exported and inherited by child processes (`$HOME`, `$USER`, `$PATH`, or your own with `export APP_ENV="production"`). Special variables, which Bash sets: `$0` the script name, `$1`… the arguments, `$#` how many, `"$@"` all of them, `$?` the last exit code, `$$` the shell's PID. You can also make them `local` to a function or `readonly`, and store a command's output with `$(…)`.

**Q: What is the difference between a shell variable and an environment variable?**

A: A shell variable (`APP_ENV=prod`) is seen only by the current shell. An environment variable (`export APP_ENV=prod`) is copied to every program the shell starts, so a script or a `node` process can read it. That is why a script sees an empty value when you forget `export`.

**Q: What does `$?` hold, and why does it matter in scripts?**

A: The exit code of the last command: `0` means success, anything else means failure. `if` tests it, and `set -e` stops a script when it is not `0`. End your own script with `exit 1` on failure so cron, systemd and CI know it failed.

**Q: How do you debug problems in a shell script?**

A: First, print the values you are unsure of with `echo … >&2`. Second, trace it with `set -x` (or run `bash -x script.sh`): Bash prints every command with its variables filled in before running it, so you can see where the values go wrong. Before running, `bash -n` checks the syntax and `shellcheck` finds common bugs. To stop bugs from spreading, start scripts with `set -euo pipefail`, and check exit codes with `$?`.

**Q: What is the difference between `set -x` and `set -e`?**

A: `set -x` only shows you what runs, for debugging: each command is printed with a `+` before it runs. `set -e` changes what happens: the script stops at the first command that fails. You often use both while fixing a script, and keep only `set -e` (with `-u` and `-o pipefail`) afterwards.

**Q: Give the purpose of the shebang line.**

A: From the notes: the shebang line is at the top of each script and is used to determine the engine's location, and is used to execute the script. (Added: the "engine" is the **interpreter**, the program that reads and runs the script.) The first line, such as `#!/bin/bash` or `#!/usr/bin/env python3`, starts with `#!`. When you run `./deploy.sh`, the kernel reads that line and starts that program with the script's path, so it runs as `/bin/bash ./deploy.sh`. `#!/usr/bin/env bash` finds bash through `PATH`, which is more portable. Without a shebang, the script runs in whatever shell starts it, which can be `sh` (dash on Ubuntu) and break Bash-only features. The shebang is ignored when you name the interpreter yourself, as in `bash deploy.sh`; to Bash it is just a comment, because it starts with `#`.

**Q: What is a metacharacter?**

A: A character that the shell treats as an instruction, not as text, and acts on before the command runs. Examples: `*`, `?` and `[ ]` match file names (`ls s*` lists files starting with `s`), `$` reads variables, `|` pipes, `>` redirects, and `;`, `&&` and `&` join or background commands. Quotes and `\` switch them off: `echo '*'` prints a star instead of the file names.

## Chapter 4: The file system and moving around

### 4.1 One tree

Linux uses a hierarchical filesystem tree. `/` is the root directory, the top of the filesystem hierarchy. It is different from `/root`, which is normally the home directory of the root administrator account.

Common directories:

| Directory | What it holds |
| --- | --- |
| `/` | Top of the filesystem hierarchy |
| `/home` | Home directories for regular users, for example `/home/himanshu` |
| `/root` | Root user's home directory |
| `/etc` | System-wide configuration files |
| `/var` | Variable data such as logs, caches and spool data |
| `/tmp` | Temporary files |
| `/boot` | Files needed for booting |
| `/usr` | Many user applications, libraries and shared resources |
| `/bin` | Essential user commands; on many modern Ubuntu systems this is a link into `/usr/bin` |
| `/dev` | Device files representing devices and kernel interfaces |
| `/mnt` | A conventional mount point for temporarily mounted filesystems |
| `/opt` | Optional/add-on application software |

### 4.2 Path symbols

| Symbol | Meaning |
| --- | --- |
| `/` | Filesystem root when used at the beginning of a path |
| `.` | Current directory |
| `..` | Parent directory (one level up) |
| `~` | Current user's home directory |

**Absolute path**: starts from `/`. Example:

```bash
cd /home/himanshu/devops/scripts
```

**Relative path**: interpreted from the current directory. If the current directory is `/home/himanshu/devops/linux`:

```bash
cd ../scripts
```

This goes up to `/home/himanshu/devops` and then enters `scripts`.

### 4.3 Navigation commands

```bash
pwd       # Print the current working directory (usually as an absolute path).
ls        # List directory contents.
ls -la    # Show detailed listing, including hidden entries.
cd DIR    # Change directory.
cd ..     # Move to parent directory.
cd ~      # Move to the current user's home directory.
```

### Interview questions

**Q: What is the difference between `/` and `/root`?**

A: `/` is the root of the whole file tree, the folder everything else is inside. `/root` is just the home folder of the root (administrator) user.

**Q: Absolute vs relative path?**

A: An absolute path starts at `/` and means the same thing from anywhere (`/home/himanshu/devops/scripts`). A relative path starts from where you are now (`../scripts`). Scripts and services should use absolute paths, because their current directory isn't always what you expect.

**Q: Where would you look for a service's configuration and its logs?**

A: Configuration usually lives under `/etc` (for example `/etc/nginx/`), and logs under `/var/log` or in the systemd journal (`journalctl -u <service>`).

## Chapter 5: Files, users and permissions

### 5.1 Reading `ls -l`

A detailed listing such as:

```text
-rw-r--r-- 1 himanshu himanshu 0 Dec 25 secret.txt
```

can be read as:

| Part | Meaning |
| --- | --- |
| `-` | Regular file (`d` would indicate a directory) |
| `rw-` | Owner permissions |
| `r--` | Group permissions |
| `r--` | Permissions for others |
| `1` | Hard-link count |
| First `himanshu` | Owner user |
| Second `himanshu` | Owner group |
| `0` | File size in bytes |
| `Dec 25` | Displayed modification date/time information |
| `secret.txt` | Filename |

### 5.2 Permission letters and numbers

- `r` = read.
- `w` = write.
- `x` = execute (for directories, `x` means the ability to search/traverse the directory).
- `-` = permission not granted.

The three permission groups are owner, group and others. Numeric permissions use read (r) = 4, write (w) = 2, execute (x) = 1 and no permission = 0. So:

- `rwx` = 4 + 2 + 1 = 7.
- `rw-` = 4 + 2 = 6.
- `r--` = 4.

Therefore:

```bash
chmod 644 secret.txt
```

means owner has read/write (6), group has read (4), and others have read (4).

> ⚠️ **Note added for this guide**: 644 lets every user on the machine read the file. For a file that really holds a secret (an `.env` file, an SSH key), use `chmod 600` so only the owner can read and write it. The notes' example is correct as an explanation of 644; it just isn't the setting to use for real secrets.

To add execute permission:

```bash
chmod +x script.sh
```

Then run an executable script from the current directory with:

```bash
./script.sh
```

If the script is readable, you can also ask Bash to interpret it without making it executable:

```bash
bash script.sh
```

Why permissions matter: they control who can read, modify, execute or traverse files and directories. They help protect system files and application data.

Other related commands:

```bash
chmod 755 script.sh
sudo chown user:group file.txt
ls -l file.txt
```

`chmod 755` gives the owner read, write and execute (7) and everyone else read and execute (5). `chown` changes the owner and group, and needs `sudo` because only root may give a file away.

### 5.3 Default permissions and `umask`

From the notes of 1 January 2027: any file created in Linux or UNIX has default permissions. The default permission of newly created files is `rw-rw-r--`, which is `664`.

(Added, and two corrections to the notes, flagged here rather than changed silently.)

- The command is **`umask`** (user file-creation mask), not "unmask". It does not show a file's permissions; `ls -l` does that. `umask` shows the **mask**: the permission bits that are taken away from every new file and folder.
- The `664` in the notes is true only when the umask is `0002`, which is Ubuntu's default for normal users. With a umask of `0022` (the usual one for root and on many other systems), new files get `644`.

How it works: programs create files asking for `666` (`rw-rw-rw-`, read and write for everyone, never execute) and folders asking for `777`. The kernel removes the bits set in the umask:

| umask | New file (666 minus the mask) | New folder (777 minus the mask) | Who gets it |
| --- | --- | --- | --- |
| `0002` | `664` `rw-rw-r--` | `775` `rwxrwxr-x` | Ubuntu normal users |
| `0022` | `644` `rw-r--r--` | `755` `rwxr-xr-x` | root, many servers |
| `0077` | `600` `rw-------` | `700` `rwx------` | private files, such as keys |

"Minus" is a shortcut: the mask really turns bits off (666 AND NOT mask), which is why a umask of `0003` still gives `664`, not `663`. The mask is shown with 4 digits; the first is for the special bits (setuid, setgid, sticky) and is almost always `0`.

```bash
umask          # shows the current mask, for example 0002
umask -S       # the same as letters: u=rwx,g=rwx,o=rx
touch new.txt && ls -l new.txt
umask 077      # this shell only: new files become 600
```

New files never get `x` by default, whatever the umask: that is why a new script needs `chmod +x`. To keep a different umask, put the `umask` line in `~/.bashrc`; for a systemd service, set `UMask=` in its unit file.

### Interview questions

**Q: What does `chmod 644` mean, and when would you use 600 instead?**

A: 644 is `rw-r--r--`: the owner can read and write, the group and others can only read. Use it for normal files. Use 600 (`rw-------`) for secrets such as `.env` files and private keys, so no other user can read them.

**Q: What does `x` mean on a directory?**

A: Permission to enter and pass through it (search/traverse). Without `x`, you can't `cd` into the directory or reach files inside it, even if you know their names.

**Q: Why does `./script.sh` fail with "Permission denied", but `bash script.sh` works?**

A: `./script.sh` asks the kernel to execute the file, which needs the `x` bit. `bash script.sh` runs Bash and only asks Bash to read the file, which needs only `r`. Fix it with `chmod +x script.sh`.

**Q: What are the default permissions of a file when it is created?**

A: It depends on the **umask**. Programs ask for `666` (`rw-rw-rw-`) for files and `777` for folders, and the umask removes bits from that. On Ubuntu a normal user's umask is `0002`, so a new file is `664` (`rw-rw-r--`) and a new folder `775`. With `0022`, the usual root default, a file is `644` and a folder `755`. Check yours with `umask`, and check a file with `ls -l`. (The notes said the command is "unmask" and that it shows a file's permissions: it is `umask`, and it shows the mask, not the file.)

**Q: Your umask is `027`. What permissions does a new file get, and a new folder?**

A: A file: 666 with 027 removed is `640` (`rw-r-----`): the owner reads and writes, the group reads, others get nothing. A folder: 777 with 027 removed is `750` (`rwxr-x---`). It is a common choice on servers, so other users cannot read app files.

## Chapter 6: Processes, threads, CPU and scheduling

The [processes and threads topic](/topic/processes-threads/?read) goes deeper on this chapter, with diagrams and code.

### 6.1 Program vs process

A **program** is stored code, such as `app.js` or the Node.js executable. A **process** is an instance of a program that is currently running.

When you run:

```bash
node app.js
```

Linux starts a process for the Node.js program. A process generally has its own virtual address space and OS-managed resources.

### 6.2 PID

**PID** means Process ID. The OS assigns a process identifier so it can identify and manage that process. PIDs are unique among currently existing processes in the relevant PID namespace, but a PID can be reused after a process exits. (A **namespace** is a Linux feature that gives a group of processes their own view of a resource; containers use a PID namespace, which is why the main process inside a container is often PID 1.)

### 6.3 Threads

A **thread** is an execution unit within a process and is schedulable by the OS. A process has at least one thread and can have multiple threads.

```mermaid
flowchart TB
  subgraph P["One process (PID 4120)"]
    SH["Shared by all its threads:<br/>virtual address space (heap, global data),<br/>open file descriptors"]
    T1["Thread 1<br/>own stack, registers,<br/>program counter, TID"]
    T2["Thread 2<br/>own stack, registers,<br/>program counter, TID"]
    T1 --- SH
    T2 --- SH
  end
```

Threads belonging to the same process generally share:

- The process's virtual address space, including heap and global data.
- Many process resources, such as open file descriptors.

Each thread has its own:

- Stack.
- CPU register state and instruction pointer/program counter.
- Scheduling/execution state.
- Thread identifier (TID).

Threads are not necessarily permanently bound to CPU cores. The OS scheduler decides which eligible thread runs on which logical CPU, subject to affinity and other constraints.

### 6.4 Process vs thread

- A process is a running program with its own resource context and address space.
- A thread is an execution path within a process.
- Threads in one process can share memory, which supports efficient communication but requires synchronization to avoid data races.
- A process generally provides stronger memory isolation from other processes.

If a thread exits or fails in a recoverable way, other threads may continue. However, a fatal error such as certain segmentation faults can terminate the entire process and all its threads.

**Node.js note**: Node.js `worker_threads` provide separate JavaScript execution environments (isolates). Ordinary JavaScript objects are not automatically shared between workers. Workers can communicate by messaging or use explicitly shared memory such as `SharedArrayBuffer`.

### 6.5 CPU cores and hardware threads

A **CPU core** is a physical execution core. Some processors support **simultaneous multithreading (SMT)**, which may expose more than one hardware thread (logical CPU) per physical core. Intel has used the name Hyper-Threading for its SMT implementation on supported processors. Not every CPU core supports two hardware threads.

Do not confuse:

- **Application/OS thread**: a thread created by a program and scheduled by the OS.
- **Hardware thread/logical CPU**: an execution context exposed by a CPU core to the OS.

An application thread is not the same thing as a hardware thread and is not permanently assigned to one core.

The OS scheduler selects runnable threads and assigns them CPU time. If enough logical CPUs are available, multiple threads can execute at the same time. If there are more runnable threads than logical CPUs, they take turns.

(Added example: the Ryzen 5 3550H has 4 cores with SMT, so `nproc` reports 8 logical CPUs.)

### 6.6 CPU, RAM, CPU-bound and I/O-bound work

The CPU executes instructions. A process/thread that performs many calculations can use a lot of CPU time.

RAM is temporary working memory. Programs and their data use RAM while running. The OS manages memory allocation and mapping; it does not usually give every process a fixed CPU percentage or a fixed physical RAM amount automatically.

A process showing 95% CPU usage is using substantial CPU execution capacity. The exact interpretation depends on the tool and its reporting convention. On systems with multiple cores, a process's percentage can be reported relative to one core or relative to the whole machine, depending on the tool. (Added: by default, Linux `top` counts 100% as one full logical CPU, so a busy process on 8 logical CPUs can show up to 800%.)

High CPU usage may be caused by:

- Heavy calculations or compilation.
- A tight loop or inefficient code.
- High request volume.
- Large data processing.
- Excessive retries or busy-waiting.

An API request waiting for a network response is generally I/O-bound; while it waits, it usually does not need to continuously occupy a CPU core. A tight retry loop without suitable waiting/backoff can waste CPU. Processing a large response can also be CPU-intensive.

| | CPU-bound | I/O-bound |
| --- | --- | --- |
| Limited by | The amount of computation and available CPU capacity | Waiting for input/output: network responses, disk reads, database calls |
| Example | Calculating millions of values, compiling or minifying code | Sending an API request and waiting for the response |
| Helped by | More or faster cores | Doing other work while waiting (async I/O, more concurrency) |

A program can use high CPU while using relatively little RAM. CPU utilization and memory usage measure different resources. Artifact size on disk is also not the same as RAM usage.

### 6.7 Concurrency, parallelism and context switching

**Concurrency** means multiple tasks can make progress during overlapping periods. On a single CPU core, the OS can rapidly switch between runnable tasks so each makes progress, even though only one thread executes on that core at a given instant.

**Parallelism** means tasks are actually executing at the same instant on different CPU cores/logical CPUs.

A multicore system can support both concurrency and parallelism. Concurrency is about managing multiple tasks and their progress; parallelism is simultaneous execution.

**Context switching**: when the OS switches a CPU from one thread/process to another, it saves the state of the previous execution context and restores the state of the next one.

With one CPU core and two runnable processes, Linux can let both make progress by switching between them. It cannot execute both instruction streams at exactly the same instant on that one core.

With four available logical CPUs, four runnable threads may execute simultaneously, but the scheduler, workload, affinity and system conditions determine actual placement and execution.

### 6.8 Commands

```bash
ps aux       # Show a process listing.
top          # Interactive, live process and resource monitor.
pgrep node   # Find process IDs matching node.
kill PID     # Send the default termination signal to a process.
```

(Added: the default signal is `SIGTERM`, a polite "please stop" the program can catch to clean up. `kill -9 PID` sends `SIGKILL`, which can't be caught: use it only when `SIGTERM` doesn't work.)

### 6.9 Process states

From the notes of 1 January 2027, the four stages of a Linux process:

- **Waiting**: the Linux process is waiting for a resource.
- **Running**: the Linux process is currently running.
- **Stopped**: the Linux process has been stopped after successful execution.
- **Zombie**: the Linux process is still in the process table, but it has stopped.

(Added, with one correction flagged here rather than changed silently: **stopped does not mean finished.** A stopped process is *paused*, for example after Ctrl+Z or the `SIGSTOP` signal, and can carry on with `fg`, `bg` or `kill -CONT <PID>`. A process that finishes, successfully or not, **exits**. It then becomes a zombie until its parent reads its exit code.)

`ps aux` and `top` show the state in the STAT or S column:

| Letter | State | What it means |
| --- | --- | --- |
| `R` | Running | On a CPU now, or ready and waiting for one |
| `S` | Sleeping (interruptible) | Waiting for something: input, a network reply, a timer. Most processes are here most of the time |
| `D` | Uninterruptible sleep | Waiting on disk or network storage; even `kill -9` cannot stop it until the wait ends |
| `T` | Stopped | Paused by Ctrl+Z or `SIGSTOP`; resumes with `SIGCONT` |
| `Z` | Zombie | Finished, but its entry stays in the process table until the parent collects its exit code with `wait()` |

The notes' "Waiting" covers both `S` and `D`. A zombie uses no CPU or memory, only a process table entry, so `kill -9` on it does nothing: it is already dead. Fix the parent (or restart it); when the parent ends, `systemd` adopts the zombie and cleans it up.

```bash
ps -eo pid,stat,comm | awk '$2 ~ /^Z/'   # list zombie processes
ps -o ppid= -p <zombie PID>              # find its parent
sleep 100                                # then press Ctrl+Z: it becomes T (stopped)
jobs                                     # list stopped and background jobs
fg                                       # bring it back to the foreground: R or S again
```

Many processes stuck in `D` usually mean slow or broken storage, such as a hung NFS mount. They also raise the load average, even though they use no CPU.

### Interview questions

**Q: What is the difference between a process and a thread?**

A: A process is a running program with its own address space and resources; a thread is an execution path inside a process. Threads of one process share its memory and open files, but each has its own stack, registers and program counter. Processes are isolated from each other; threads share memory, so they are cheaper to communicate between but need synchronization to avoid data races.

**Q: Concurrency vs parallelism?**

A: Concurrency is tasks making progress in overlapping periods, possibly by taking turns on one core. Parallelism is tasks running at the same instant on different cores. One core can be concurrent but never parallel.

**Q: What is a context switch, and why does it matter?**

A: The OS saving one thread's state and restoring another's so the CPU can switch between them. It costs time, so thousands of busy threads on a few cores can spend real CPU on switching instead of work.

**Q: A Node.js API shows 95% CPU. What could cause it?**

A: Waiting on the network shouldn't use CPU, so look for CPU work: a tight loop or busy retry without backoff, heavy JSON parsing or processing of large responses, synchronous crypto or compression, or simply high request volume. Check with `top`, then profile the process.

**Q: What is the difference between a CPU core and a hardware thread?**

A: A core is a physical execution unit. With SMT (Hyper-Threading on Intel), one core exposes two hardware threads, or logical CPUs, to the OS. They share the core's resources, so two hardware threads are not as fast as two full cores.

**Q: Tell about the four stages of a Linux process.**

A: Running (`R`: on a CPU or ready for one), waiting or sleeping (`S` for an event such as input or the network, `D` for disk, which cannot be interrupted), stopped (`T`: paused by Ctrl+Z or `SIGSTOP`, resumed with `SIGCONT`) and zombie (`Z`: finished, but its entry stays until the parent reads its exit code). Stopped means paused, not finished: a finished process exits and is a zombie until its parent calls `wait()`. You see the state in the STAT column of `ps aux`.

**Q: How do you get rid of a zombie process?**

A: You cannot kill it: it is already dead, so `kill -9` does nothing. Its parent has not collected its exit code. Find the parent with `ps -o ppid= -p <PID>`, then fix or restart the parent. When the parent ends, `systemd` (PID 1) adopts the zombie and removes it. A few zombies are harmless; thousands can use up all process IDs.

## Chapter 7: Memory: virtual memory, paging, swap and OOM

### 7.1 Virtual memory

Each process normally sees its own **virtual address space**. Programs use virtual addresses; the CPU's **memory-management unit (MMU)**, using **page tables** maintained by the OS, translates virtual addresses to physical memory addresses.

```mermaid
flowchart LR
  A["Process A<br/>virtual addresses"] --> PT["Page tables<br/>(kept by the OS)"]
  B["Process B<br/>virtual addresses"] --> PT
  PT --> MMU["MMU in the CPU<br/>translates each address"]
  MMU --> RAM["Physical RAM"]
  MMU -.->|"page not in RAM"| SW["Swap on disk"]
```

Virtual address-space size is not the same as physical RAM usage. Three processes each having a 4 GB virtual address space do not necessarily require 12 GB of physical RAM. Some virtual pages may not be backed by physical RAM at that moment, may be shared, may be mapped from files, or may not have been touched.

(Added: this is why `top` shows two memory numbers. `VIRT` is the size of the virtual address space; `RES`, resident memory, is what is really in RAM now. `RES` is the one to watch.)

### 7.2 Paging and demand paging

Memory is managed in fixed-size units called **pages** (4 KB each on most Linux systems). With **demand paging**, a page is brought into physical memory when it is needed, rather than requiring every possible page to be loaded immediately.

### 7.3 Swap

**Swap** is disk space that Linux can use to hold some memory pages when appropriate. Disk is much slower than RAM. Swap is one part of Linux memory management; it is not simply equivalent to extra physical RAM.

### 7.4 Memory reclamation and the OOM killer

When memory pressure increases, Linux may reclaim caches and other reclaimable memory. If swap is configured, it may move pages to swap. If the system cannot satisfy memory demands, the **Out-Of-Memory (OOM)** mechanism may select a process to terminate to recover memory.

(Added: in containers this is the most common crash you'll debug. A container that goes over its memory limit is killed by the OOM killer, and ECS or Kubernetes reports it as `OOMKilled` or exit code 137.)

Useful commands:

```bash
free -h       # Show memory and swap information in human-readable units.
top           # Monitor memory and processes.
ps aux        # Inspect processes.
```

### Interview questions

**Q: What is virtual memory?**

A: Each process gets its own private address space. The CPU's MMU translates those virtual addresses to physical RAM using page tables the OS keeps. It isolates processes from each other and lets the OS load pages only when needed, share them, or move them to swap.

**Q: Three processes each have a 4 GB virtual address space. Do they need 12 GB of RAM?**

A: No. Virtual size isn't physical use: many pages are never touched, some are shared (libraries), some are mapped from files and only loaded on demand. Look at resident memory (`RES` in `top`) for what is really in RAM.

**Q: What is the OOM killer?**

A: When Linux can't free enough memory by reclaiming caches or swapping, it picks a process and kills it to recover memory. In containers, going over the memory limit triggers it, shown as `OOMKilled` or exit code 137.

**Q: Is swap just extra RAM?**

A: No. It's disk space for pages the kernel moves out of RAM. Disk is far slower, so a server that swaps heavily slows down badly. Swap is a safety margin, not a replacement for enough RAM.

## Chapter 8: Services: systemd, systemctl, Nginx and cron

### 8.1 Services and systemd

A **service** is a program or background process that provides functionality, such as SSH, Nginx, Docker or PostgreSQL.

Many Linux distributions, including Ubuntu, use **systemd** as the init system and service manager. It starts and manages system services and other units. (The **init system** is the first process the kernel starts at boot, PID 1, which starts everything else.)

`systemctl` is the command-line tool used to inspect and manage systemd units.

```bash
sudo systemctl status nginx    # Show Nginx service status.
sudo systemctl start nginx     # Start Nginx now.
sudo systemctl stop nginx      # Stop Nginx.
sudo systemctl restart nginx   # Restart Nginx.
sudo systemctl enable nginx    # Configure Nginx to start automatically at boot (where supported/configured).
sudo systemctl disable nginx   # Disable automatic startup at boot.
```

`active (running)` means systemd reports the service as active and running. It does not by itself prove that the application is healthy from a user's perspective; an HTTP check and logs may also be needed.

### 8.2 Nginx

**Nginx** is web server software commonly used to serve static files, act as a **reverse proxy** (receive requests from users and pass them to an app behind it), terminate TLS and load-balance traffic.

Example request flow:

```mermaid
flowchart LR
  B["Browser"] --> N["Nginx"] --> A["Node.js application"] --> D["Database"]
```

A DevOps engineer checks service status and logs when a website or service is unavailable. The [load balancer topic](/topic/load-balancer/?read) explains the load-balancing side.

### 8.3 Scheduled tasks: cron and crontab

From the notes of 1 January 2027: CRONTAB stands for CRON Table. It uses the cron schedule to execute tasks: it is the list of commands used for running regular scheduled tasks.

(Added, with one correction flagged here rather than changed silently: the notes say "the scheduler is called CRONTAB". The scheduler is **cron**, a background service, or daemon, that wakes every minute. **crontab** is the table of jobs it reads, and also the command you use to edit that table.)

Each line of a crontab is five time fields, then the command:

```text
┌───────── minute (0–59)
│ ┌─────── hour (0–23)
│ │ ┌───── day of the month (1–31)
│ │ │ ┌─── month (1–12)
│ │ │ │ ┌─ day of the week (0–7; 0 and 7 are both Sunday)
│ │ │ │ │
0 2 * * * /opt/backup.sh >> /var/log/backup.log 2>&1
```

That line runs `/opt/backup.sh` every day at 02:00. It adds the script's output and errors to a log file, so you can see what happened.

| Line | When it runs |
| --- | --- |
| `*/15 * * * *` | Every 15 minutes |
| `0 9 * * 1-5` | 09:00, Monday to Friday |
| `30 18 1 * *` | 18:30 on the 1st of every month |
| `@reboot` | Once, when the machine starts |

`*` means "every"; `*/15` means "every 15th"; `1-5` is a range and `1,15` a list.

```bash
crontab -e            # edit your own crontab (opens an editor)
crontab -l            # list your jobs
crontab -l -u deploy  # list another user's jobs (as root)
crontab -r            # remove ALL your jobs: careful, no confirmation
```

Where jobs live: each user has their own crontab, edited with `crontab -e` (stored under `/var/spool/cron/crontabs/`; don't edit those files by hand). System jobs live in `/etc/crontab` and `/etc/cron.d/`, and those lines have an extra field: the user to run as. On Ubuntu the service is `cron` (`systemctl status cron`); on Red Hat systems it is `crond`.

> ⚠️ **Why jobs work by hand but fail in cron**: cron starts jobs with a tiny environment. `PATH` is usually just `/usr/bin:/bin`, and `~/.bashrc` is not read. Use full paths to commands and files. Also check the server's time zone with `timedatectl`: cloud servers are often in UTC, so `0 2 * * *` runs at 07:30 in India. Logs of what cron started: `grep CRON /var/log/syslog`.

systemd **timers** are the newer alternative: they log to the journal and can catch up on runs missed while the machine was off. `systemctl list-timers` shows them.

### Interview questions

**Q: What is systemd, and what does `systemctl enable` do?**

A: systemd is Ubuntu's init system and service manager, the first process started at boot, which starts and supervises services. `systemctl start` runs a service now; `systemctl enable` makes it start automatically on every boot. They are separate: a service can be running but not enabled, or enabled but stopped.

**Q: `systemctl status nginx` says `active (running)`, but the website is down. What next?**

A: "Running" only means the process is alive. Check that it answers: `curl -I http://localhost`. Then read the logs (`journalctl -u nginx`, `/var/log/nginx/error.log`), check it listens on the right port (`ss -tlnp`), and check what's behind it: is the Node.js app up, can it reach the database, and does the firewall or security group allow the traffic?

**Q: What is a reverse proxy?**

A: A server, such as Nginx, that sits in front of your application, receives the users' requests and forwards them to the app. It can serve static files, end TLS, add headers, cache, and balance load across several app instances.

**Q: What is crontab?**

A: crontab, short for "cron table", is the list of scheduled jobs for a user: each line is five time fields (minute, hour, day of month, month, day of week) and a command. The **cron** daemon reads these tables every minute and runs what is due. The same name is the command to manage them: `crontab -e` to edit, `crontab -l` to list.

**Q: Write a cron line that runs `/opt/cleanup.sh` at 02:00 every day and keeps its output.**

A: `0 2 * * * /opt/cleanup.sh >> /var/log/cleanup.log 2>&1`. `0 2` is minute 0 of hour 2; the three `*` mean every day, month and weekday. `* 2 * * *` would be wrong: it runs every minute from 02:00 to 02:59.

**Q: A script works when you run it, but not from cron. Why?**

A: Usually the environment: cron has a minimal `PATH` and does not read `~/.bashrc`, so commands and relative paths the script relies on are not found. Use full paths, redirect output to a log to see the error, check it is executable, and check the server's time zone.

## Chapter 9: Command reference

All the commands from the day, exactly as in the notes.

### 9.1 Navigation and files

```bash
pwd                       # Print current working directory.
ls                        # List directory contents.
ls -la                    # Detailed listing, including hidden entries.
cd DIR                    # Change directory.
mkdir devops              # Create a directory.
touch hello.txt           # Create an empty file if it does not exist; if it exists, update timestamps.
cat file.txt              # Display file contents.
less file.txt             # View a file page by page.
head -n 5 file.txt        # Show the first five lines.
tail -n 5 file.txt        # Show the last five lines.
tail -f app.log           # Follow new log entries as they are appended.
cp source dest            # Copy a file.
mv old new                # Move or rename a file.
rm file.txt               # Remove a file (use carefully).
find /home -name '*.js'   # Find files matching a name pattern.
grep 'error' app.log      # Search for matching text in a file.
```

### 9.2 Output, pipes and file redirection

```bash
echo "Hello"               # Print text.
echo "Hello" > a.txt       # Write/overwrite a file using shell redirection.
echo "More" >> a.txt       # Append to a file.
command1 | command2        # Send command1's standard output to command2's standard input.
echo "Hello" | tee a.txt   # Display the text and write it to a.txt.
echo "More" | tee -a a.txt # Display the text and append it to a.txt.
```

`>` replaces the whole file; `>>` adds to the end. Mixing them up is a classic way to wipe a log or config file.

### 9.3 sudo and tee

```bash
sudo COMMAND   # Run a command with elevated privileges (normally as root if permitted).
```

An important redirection detail:

```bash
sudo echo "Hello" > /etc/example.conf
```

may fail because the current shell opens the file for `>` redirection before running sudo. The shell itself is not elevated.

Instead use:

```bash
echo "Hello" | sudo tee /etc/example.conf
```

For append:

```bash
echo "More" | sudo tee -a /etc/example.conf
```

Here `tee` itself runs as root, so it is allowed to write the file.

### 9.4 curl, the HTTP and transfer tool

```bash
curl https://example.com           # Make an HTTP GET request by default and display the response.
curl -I https://example.com        # Fetch response headers (HEAD request).
curl -v https://example.com        # Show verbose connection/request details.
curl -L https://example.com        # Follow redirects.
curl -o page.html https://example.com   # Save response body to a file.
curl -X POST https://api.example.com/users \
     -H "Content-Type: application/json" \
     -d '{"name":"Himanshu"}'      # Send a POST request with a JSON body.
```

### 9.5 Other useful commands

```bash
chmod +x script.sh       # Add execute permission.
chmod 644 file.txt       # Owner read/write; group and others read.
ps aux                   # List processes.
top                      # Interactive process monitor.
pgrep node               # Find PIDs matching node.
df -h                    # Show filesystem disk capacity/usage.
du -sh /var/log          # Show total size of a directory.
free -h                  # Show RAM and swap usage.
uname -r                 # Show Linux kernel version.
cat /etc/os-release      # Identify the Linux distribution.
sudo apt update          # Refresh APT package indexes on Ubuntu.
sudo apt install nginx   # Install Nginx on Ubuntu (if repositories are configured).
```

### 9.6 Checking disk usage

From the notes of 1 January 2027, there are 3 different methods to check the disk usage using shell commands:

- **`dfspace`**: used to check the free disk space in megabytes.
- **`df`**: used to check the free disk space.
- **`du`**: used to check the directory-wise disk usage. Example: `du -sh /data01/*`

(Added, with one correction flagged here rather than changed silently: **`dfspace` is not on Ubuntu** or other modern Linux systems. It came from old commercial Unix (SCO). On Linux, use `df -m` for megabytes, or `df -h` for sizes that are easy to read.)

```bash
df -h                          # every mounted filesystem: size, used, available, use %
df -h /                        # only the filesystem that holds /
df -m                          # sizes in megabytes, what dfspace used to show
df -i                          # inodes: "No space left on device" with free space left
du -sh /data01/*               # size of each item in /data01 (from the notes)
du -sh /var/* | sort -h        # the biggest folders in /var, last
du -h --max-depth=1 / 2>/dev/null | sort -h | tail -n 10   # the 10 biggest top-level folders
```

`-h` means "human-readable": `4.2G` instead of a count of blocks. `sort -h` sorts such sizes correctly, so `900M` comes before `4.2G`. `2>/dev/null` hides "Permission denied" errors from folders you cannot read.

In a script, read the use % as a number and act on it:

```bash
#!/bin/bash
USED=$(df --output=pcent / | tail -n 1 | tr -dc '0-9')
if (( USED >= 80 )); then
  echo "Disk / is ${USED}% full" >&2
  exit 1
fi
```

`df --output=pcent /` prints a header and a value like ` 42%`; `tail -n 1` drops the header, and `tr -dc '0-9'` keeps only the digits.

> ⚠️ When `df` says the disk is full but `du` finds nothing big, a deleted file may still be open by a running program: `sudo lsof +L1` lists those. The space comes back when the program closes the file or restarts.

### Interview questions

**Q: Why does `sudo echo "x" > /etc/file` fail with "Permission denied"?**

A: The redirection `>` is done by your own shell, which isn't root, before `sudo` runs. `sudo` only elevates `echo`. Use `echo "x" | sudo tee /etc/file` (or `tee -a` to append), so the program that writes the file runs as root.

**Q: What is the difference between `>` and `>>`?**

A: `>` creates or overwrites the file; `>>` appends to it. Use `>>` for logs, and double-check `>` on any file you care about.

**Q: How do you see only the headers of a response, and follow redirects?**

A: `curl -I` sends a HEAD request and prints the headers; `curl -L` follows redirects. `curl -v` shows the whole conversation: DNS, connection, TLS, request and response headers.

**Q: `df -h` vs `du -sh`?**

A: `df -h` shows how full each mounted filesystem is. `du -sh <folder>` shows how much space one folder uses. Use `df` to see that the disk is full, then `du` to find what is filling it.

**Q: How would you check disk usage using shell commands?**

A: `df -h` shows how full each filesystem is (`df -m` gives megabytes; the old Unix `dfspace` command does not exist on Ubuntu). `du -sh /data01/*` shows how much each folder uses, and `du -sh /var/* | sort -h` finds the biggest. In a script, `df --output=pcent /` gives the use % to compare with a limit. If the disk is "full" with space left, check inodes with `df -i`; if `df` and `du` disagree, look for deleted but open files with `lsof +L1`.

## Chapter 10: Shell scripting

From the notes of 1 January 2027: a set of shell scripting interview questions. Each one keeps the notes' wording and code. Anything added says so, and where the notes were wrong or out of date, a note beside them says what changed and why. Every command and output marked "(checked)" was run on Ubuntu with Bash for this guide.

### 10.1 Reading command-line arguments

From the notes: the bash shell has special variables reserved to point to the arguments that we pass through a shell script. Bash saves these variables numerically (`$1`, `$2`, `$3`, … `$n`). We also have some special characters which are positional parameters, but their function is closely tied to our command-line arguments.

The special character `$#` stores the total number of arguments. We also have `$@` and `$*` to denote all the arguments. We use `$$` to find the process ID of the current shell script, while `$?` can be used to print the exit code for our script.

(Flagged: the notes call `$@` and `$*` "wildcard characters". They are **special parameters**, not wildcards: a wildcard such as `*` matches file names, see 3.6.)

The script from the notes:

```bash
#!/bin/sh
echo "Script Name: $0"
echo "First Parameter of the script is $1"
echo "The second Parameter is $2"
echo "The complete list of arguments is $@"
echo "Total Number of Parameters: $#"
echo "The process ID is $$"
echo "Exit code for the script: $?"
```

Run it with four arguments:

```bash
./PositionalParameters.sh learning command line arguments
```

Output (checked; your process ID will differ):

```text
Script Name: ./PositionalParameters.sh
First Parameter of the script is learning
The second Parameter is command
The complete list of arguments is learning command line arguments
Total Number of Parameters: 4
The process ID is 14289
Exit code for the script: 0
```

(Added.) The last line says `0` because `$?` is the exit code of the command just before it (the previous `echo`), not of the whole script. A script's own exit code is set by `exit N`, or by its last command, and the caller reads it with `$?` after the script ends.

More you need for real scripts (added):

- Past 9, use braces: `${10}`, `${11}`. `$10` means `$1` followed by a `0`.
- `shift` drops `$1` and moves every argument one place left; `shift 2` drops two. It is how you walk through options one by one.
- Check the count first: `if [ $# -lt 1 ]; then echo "usage: $0 <env>" >&2; exit 1; fi`.
- A default when the argument is missing: `ENV="${1:-dev}"`.
- For options like `-v` or `-f file`, use the built-in `getopts`.

Source: [How to Read Command Line Arguments in Shell Scripts? (DigitalOcean)](https://www.digitalocean.com/community/tutorials/read-command-line-arguments-in-shell-scripts).

### 10.2 `$@` vs `$*`

From the notes: `$*` considers an entire set of positional arguments as a single string, whereas `$@` treats each quoted argument as a separate argument.

(Added, and clarified: this difference appears **only inside double quotes**. Unquoted, both split every argument on spaces.) Run with the three arguments `a`, `"b c"` and `d` (checked):

| Written as | What the loop gets | Count |
| --- | --- | --- |
| `"$@"` | `a`, `b c`, `d` | 3: each argument kept whole |
| `"$*"` | `a b c d` | 1: all joined into one string |
| `$*` or `$@` (no quotes) | `a`, `b`, `c`, `d` | 4: `b c` is broken in two |

So use `"$@"` to pass arguments on unchanged, as in `exec node server.js "$@"`, and `"$*"` only when you want one string, such as a log line.

### 10.3 Standard streams

From the notes: the standard streams in Linux are Standard Input, Standard Output and Standard Error.

(Added.) Each has a number, a **file descriptor**:

| Stream | Number | Default | Redirect it |
| --- | --- | --- | --- |
| Standard input (stdin) | 0 | The keyboard | `< file` |
| Standard output (stdout) | 1 | The terminal | `> file`, `>> file`, `\| next-command` |
| Standard error (stderr) | 2 | The terminal | `2> file`, `2>/dev/null`, `2>&1` (send it where stdout goes) |

`./deploy.sh > deploy.log 2>&1` saves both output and errors. The order matters: `2>&1 > file` still shows errors on the screen, because stderr was copied to where stdout pointed *before* stdout moved. A pipe `|` carries only stdout, which is why errors still appear when you pipe into `grep`.

### 10.4 Tests: does a file exist, and pattern matching

From the notes: how you will check if a file exists on the filesystem using the condition statement:

```bash
if [ -f /var/log/messages ]
then
echo "File exists."
fi
```

(Added: `/var/log/messages` is the main log on Red Hat systems; on Ubuntu it is `/var/log/syslog`.) Other file tests:

| Test | True when |
| --- | --- |
| `-e path` | It exists at all (a file, folder or anything else) |
| `-f path` | It is a regular file |
| `-d path` | It is a directory |
| `-s path` | It exists and is not empty |
| `-r` / `-w` / `-x path` | You can read / write / run it |
| `! -f path` | It is **not** a file: `if [ ! -f "$CONF" ]; then echo "missing" >&2; exit 1; fi` |

Keep the spaces inside the brackets and quote the variable: `[ -f "$FILE" ]`. `[` is really a command, so `[-f` is "command not found".

From the notes: what is the difference between `[[ $string == "efg*" ]]` and `[[ $string == efg* ]]`?

- `[[ $string == efg* ]]` checks if the string begins with `efg`.
- `[[ $string == "efg*" ]]` checks if the string is `efg`.

(Corrected: the quoted form checks whether the string is exactly **`efg*`**, with a real star at the end, not `efg`. Quotes switch off the pattern, so the `*` is just a character.) Checked: with `string="efg*"`, the quoted test is true; with `string=efgabc`, the unquoted test is true and the quoted one is false. `[[ ]]` is Bash only; in plain `sh`, use `case "$string" in efg*) … ;; esac`.

### 10.5 Strings and curly braces

From the notes: use `echo` to get part of a string variable: `echo ${variable:x:y}`, where `x` is the starting position and `y` is the string length.

```bash
variable="Her name is Jen, and she is a developer."
echo ${variable:12:6}

#Output:
#Jen, a
#As J is at index 12 start from 0, and followed by 6 characters
```

(Checked: the output is `Jen, a`. Counting from 0, `H` is 0, the space after "is" is 11 and `J` is 12; the 6 characters are `J`, `e`, `n`, `,`, a space and `a`.) Leave out the length to go to the end: `${variable:12}`. A negative start counts from the end, but needs a space: `${variable: -10}`.

From the notes: when do we need curly braces around shell variables? To read from the variable (in other words, expand the variable), you must use `$`:

```bash
$var      # use the variable
${var}    # same as above
${var}bar # expand var, and append "bar" too
$varbar   # same as ${varbar}, i.e expand a variable called varbar, if it exists.
```

Curly braces are also unconditionally required when:

- expanding array elements, as in `${array[42]}`;
- using parameter expansion operations, as in `${filename%.*}` (remove extension);
- expanding positional parameters beyond 9: `"$8 $9 ${10} ${11}"`.

(Added, checked with `f=report.tar.gz`.) The parameter expansions used most:

| Expansion | Result | What it does |
| --- | --- | --- |
| `${f%.*}` | `report.tar` | Removes the shortest match of `.*` from the end |
| `${f%%.*}` | `report` | Removes the longest match from the end |
| `${f##*.}` | `gz` | Removes the longest match of `*.` from the start: the extension |
| `${#f}` | `13` | The length of the string |
| `${f/tar/zip}` | `report.zip.gz` | Replaces the first match |
| `${1:-dev}` | `dev` if `$1` is empty | A default value |

### 10.6 Exit codes and `$?`

From the notes: the special shell variable `$?` in bash is used to get the exit status of the last command or the most recently executed process. You can use the `$?` variable to check if a command executed successfully or not, and take appropriate actions based on the result. A non-zero (1–255) exit status indicates failure.

```bash
#!/bin/bash

# Try to copy a file that does not exist
cp foo.txt bar.txt

# Check the exit status of the cp command
if [ $? -eq 0 ]; then
  echo "Copy successful"
else
  echo "Copy failed"
fi

# Output:
# cp: foo.txt: No such file or directory
# Copy failed
```

(Flagged: that error text is from macOS. On Ubuntu, GNU `cp` says `cp: cannot stat 'foo.txt': No such file or directory`, and `$?` is `1` (checked).)

(Added.) The shorter, usual way tests the command directly: `if cp foo.txt bar.txt; then echo "Copy successful"; else echo "Copy failed"; fi`. Read `$?` straight away: the next command, even an `echo`, replaces it. Some codes have a meaning: `126` found but not executable, `127` command not found, `128 + N` killed by signal N (`130` is Ctrl+C, `137` is `kill -9` or the OOM killer).

Source: [How to return exit status codes in Bash (byby.dev)](https://byby.dev/bash-exit-codes).

### 10.7 Handy one-liners

**Rename all `.txt` files to `.log` in a folder.** From the notes:

```bash
ls | cut -d. -f1 | xargs -i mv {}.txt {}.log
```

(Flagged, with what was checked.) This works for simple names, but it breaks on others. It was tried in an empty test folder holding `a.txt`, `b.txt`, `my notes.txt`, `v1.2.txt` and `pic.jpg`:

```text
mv: cannot stat 'pic.txt': No such file or directory
mv: cannot stat 'v1.txt': No such file or directory
```

`a`, `b` and `my notes` were renamed, but `v1.2.txt` was skipped. `cut -d. -f1` keeps only the text before the *first* dot, so `v1.2` became `v1`. It also tries every file, not just `.txt` ones. And `xargs -i` is an old spelling of `-I {}`. A safer way uses a loop and parameter expansion (checked, all four `.txt` files renamed, `pic.jpg` untouched):

```bash
for f in *.txt; do mv -- "$f" "${f%.txt}.log"; done
```

`*.txt` picks only `.txt` files, `${f%.txt}` removes just the final `.txt`, the quotes keep names with spaces whole, and `--` stops a name starting with `-` being read as an option. For folders inside folders: `find . -type f -name '*.txt' -exec sh -c 'mv -- "$1" "${1%.txt}.log"' _ {} \;`. Try it with `echo mv …` first, to see what would happen.

**Print only the numbers in a line.** From the notes: `grep -oP '\d+'` is used to search for and output only the numeric digits in the text. `\d+` is a regular expression pattern that matches one or more digits. The `-o` flag ensures that only matching patterns are printed, and the `-P` flag enables Perl-compatible regular expressions.

```bash
echo "finnone-integration [Version=RevNo.201963]" | grep -oP '\d+'
# Output: 201963
```

(Checked. Each match goes on its own line, so `"v2 build 45"` gives `2` and `45`. Without `-P`, the same works as `grep -oE '[0-9]+'`, which also runs on systems whose grep lacks `-P`, such as macOS.)

**List file names only, one per line.** From the notes: `ls -1` will only show the file names without any of the other attributes. `ls -1a` will only show all file names, hidden ones too, without any of the other attributes. Store the output in a variable to use later:

```bash
filelist=`ls -1 /somedir/`
```

(Added: `$( )` is the modern form of backticks and can be nested: `filelist=$(ls -1 /somedir/)`. Don't loop over `ls` output in scripts: names with spaces or new lines break it. Loop over a glob instead: `for f in /somedir/*; do …; done`.)

**Check whether a zip file contains a folder.** From the notes:

```bash
unzip -l yourfile.zip | grep -q "/$"
```

The `unzip -l` command lists the contents of the zip file. The `grep -q "/$"` command searches for a line that ends with a forward slash, indicating a directory. The `-q` option is used to suppress the output; we are only interested in the return code. If the zip file contains a directory, the command will exit with a return code 0. If it does not, the command will exit with a non-zero return code.

```bash
if unzip -l yourfile.zip | grep -q "/$"; then
    echo "The zip file contains a directory."
else
    echo "The zip file does not contain a directory."
fi
```

(Added: on a fresh Ubuntu, install it first with `sudo apt install unzip`. It only sees folders stored as their own entries, which most zip tools do.)

### 10.8 When SSH refuses your key

From the notes: check the SSH log first:

```bash
tail -n 10 /var/log/secure
tail -n 10 /var/log/auth.log
```

(Added: `/var/log/secure` is on Red Hat, CentOS and Amazon Linux; `/var/log/auth.log` is on Ubuntu and Debian. On systems without those files, use `journalctl -u ssh`, or `-u sshd`.)

SSH doesn't like it if your home or `~/.ssh` directories have group write permissions. Your home directory should be writable only by you, `~/.ssh` should be 700, and `authorized_keys` should be 600:

```bash
chmod 700 /home/user
chmod 700 /home/user/.ssh
chmod 600 /home/user/.ssh/authorized_keys
```

(Added.) The log line to look for is `Authentication refused: bad ownership or modes for directory /home/user`. The rule behind it is sshd's `StrictModes` setting: it refuses keys when these are writable by the group or others, because someone else could then add their own key. `700` on the home folder is the strictest choice; `755`, which is Ubuntu's default, is also accepted. The files must also be owned by the user: `chown -R user:user /home/user/.ssh`.

Source: [SSH Authentication Refused: Bad Ownership or Modes for Directory (ChemiCloud)](https://chemicloud.com/kb/article/ssh-authentication-refused-bad-ownership-or-modes-for-directory/).

### 10.9 Functions

(Added from the owner's practice scripts of 1 January 2027.) A function is a named block of commands. Define it first, then call it by name. Inside it, `$1`, `$2` and `"$@"` are the function's own arguments, not the script's. `local` keeps a variable inside the function.

```bash
greet() {
    local name="$1"
    echo "Hello, $name"
}

greet "DevOps"      # Hello, DevOps   (checked)
```

**`return` is a status, not a result.** It sets `$?` and holds only 0 to 255, so a bigger number wraps around (300 becomes 300 − 256 = 44):

```bash
add_status() { return $(($1 + $2)); }

add_status 2 3; echo $?        # 5    (checked)
add_status 200 100; echo $?    # 44   (checked)
```

To get a value back, print it and capture it with `$( )`:

```bash
add() { echo $(($1 + $2)); }

sum=$(add 200 100)
echo "The sum is $sum"         # The sum is 300   (checked)
```

Use `return 0` or `return 1` for yes or no, so the function fits straight into an `if`:

```bash
is_file() { [ -f "$1" ]; }     # returns the status of its last command

if is_file /etc/hostname; then echo "found"; fi    # found   (checked)
```

**A function can replace a command.** One named `echo` runs instead of the built-in `echo`. Inside it, call `builtin echo`, or it calls itself forever. `unset -f echo` removes it. For other programs, `command ls` skips a function named `ls`.

```bash
echo() { builtin echo "LOG: $*"; }

echo one two        # LOG: one two   (checked)
unset -f echo
```

### 10.10 Controlling how a script exits

(Added.) `exit N` stops the script there, and `N` (0 to 255) is the `$?` its caller reads. Inside a function, `return` leaves only the function, while `exit` ends the whole script. Typed in your terminal, `exit` closes that shell.

```bash
cd "$LOG_DIR" || exit 1                               # stop if this one command fails
mkdir -p backup || { echo "mkdir failed" >&2; exit 2; }
```

To stop on any failure, put this near the top:

```bash
set -euo pipefail
```

| Option | What it does |
| --- | --- |
| `-e` | Stops when a command fails. Commands tested by `if`, `||` or `&&` don't count (except the last one in the chain) |
| `-u` | Stops when you use a variable that was never set |
| `-o pipefail` | A pipeline (commands joined by a pipe) fails if any command in it fails, not only the last |

Watch out with `grep`: it exits with `1` when it finds nothing, even `grep -c`, which still prints `0`. With `set -e`, that stops the script:

```bash
count=$(grep -c "ERROR" app.log)             # no match: the script stops here
count=$(grep -c "ERROR" app.log || true)     # no match: count is 0, the script goes on
```

A `trap` runs a command when the script ends, however it ends. Use it to delete temporary files:

```bash
trap 'echo "script ended with status $?"' EXIT
exit 2
# script ended with status 2   (checked)
```

### Interview questions

**Q: Rename all `.txt` files to `.log` in a folder.**

A: `for f in *.txt; do mv -- "$f" "${f%.txt}.log"; done`. The notes' `ls | cut -d. -f1 | xargs -i mv {}.txt {}.log` works for simple names, but skips names with more than one dot (such as `v1.2.txt`) and tries every file in the folder. Saying why the loop is safer (only `.txt` files, only the last `.txt` removed, quotes for spaces) is what interviewers want to hear.

**Q: How do you read command-line arguments in a shell script?**

A: `$1`, `$2` … hold the arguments (`${10}` past nine), `$0` the script's name, `$#` how many there are, and `"$@"` all of them, each kept whole. Check `$#` and print a usage line when it is wrong, use `${1:-default}` for optional ones, `shift` to walk through them, and `getopts` for options like `-v`.

**Q: Name the standard streams in Linux.**

A: Standard input (0), standard output (1) and standard error (2). Redirect them with `<`, `>` and `2>`; `2>&1` sends errors where output goes, and `2>/dev/null` throws them away.

**Q: What is the difference between `$@` and `$*`?**

A: Inside double quotes, `"$@"` gives each argument as a separate word, spaces and all, while `"$*"` joins them into one string. Without quotes, both split on spaces. Use `"$@"` to pass arguments on.

**Q: How do you check if a file exists using a condition?**

A: `if [ -f /var/log/messages ]; then echo "File exists."; fi`. `-f` is a regular file, `-d` a folder, `-e` anything, and `!` turns a test around. Quote variables inside: `[ -f "$FILE" ]`.

**Q: How do you get part of a string variable?**

A: `${variable:start:length}`, counting from 0. With `variable="Her name is Jen, and she is a developer."`, `echo ${variable:12:6}` prints `Jen, a`.

**Q: What is the difference between `[[ $string == "efg*" ]]` and `[[ $string == efg* ]]`?**

A: Unquoted, `efg*` is a pattern: true when the string starts with `efg`. Quoted, it is plain text: true only when the string is exactly `efg*`, star included.

**Q: SSH refuses your key, though it is in `authorized_keys`. What do you check?**

A: The log (`/var/log/auth.log` on Ubuntu, `/var/log/secure` on Red Hat) for "bad ownership or modes". Then the permissions: the home folder not writable by the group or others, `~/.ssh` at `700`, `authorized_keys` at `600`, all owned by the user. sshd's `StrictModes` refuses keys otherwise.

**Q: What is the special shell variable `$?`?**

A: The exit status of the last command: `0` is success, 1 to 255 is failure. Read it right away, since the next command replaces it, or test the command directly with `if command; then …`.

**Q: What does `grep -oP '\d+'` do?**

A: It prints only the runs of digits in the input, one per line: `-o` prints just the matching part, `-P` turns on Perl-style patterns, where `\d` means a digit. `grep -oE '[0-9]+'` does the same without `-P`.

**Q: How do you list only file names, one per line?**

A: `ls -1` (and `ls -1a` to include hidden files). Save it with `filelist=$(ls -1 /somedir/)`, but in scripts loop over a glob (`for f in /somedir/*`) rather than over `ls` output.

**Q: How do you check whether a zip file contains a folder?**

A: `unzip -l file.zip | grep -q "/$"`: folder entries end with `/`, and `grep -q` prints nothing but exits with `0` when it finds one, so it fits straight into an `if`.

**Q: When do you need curly braces around a shell variable?**

A: When text follows the name (`${var}bar`, not `$varbar`), for array elements (`${array[42]}`), for parameter expansion (`${filename%.*}`, `${var:-default}`), and for positional parameters past 9 (`${10}`).

**Q: How do you return a value from a Bash function?**

A: Print it and capture it: `sum=$(add 200 100)`. `return` only sets an exit status from 0 to 255, so use it for success or failure.

**Q: What does `set -euo pipefail` do?**

A: The script stops when a command fails (`-e`) or a variable is unset (`-u`), and a pipeline fails if any part of it fails. Commands tested by `if` or `||` don't stop it. A `grep` with no match counts as a failure, so add `|| true` where no match is fine.

## Chapter 11: Practice exercise ⏳ Pending

Run these commands in your Ubuntu terminal, one at a time:

```bash
mkdir linux-practice
cd linux-practice
touch app.log
echo "Application started" > app.log
echo "Database connected" >> app.log
echo "Server running" >> app.log
cat app.log
tail -n 2 app.log
echo "DevOps learning" | tee notes.txt
ls -la
pwd
```

What this exercise practises:

- Creating and entering directories.
- Creating files.
- Writing and appending content.
- Reading files.
- Showing the last lines of a log.
- Writing and displaying output with tee.
- Listing files and checking the current path.

When you've run it, paste what your terminal showed into your notes, and this chapter can record the real output.

Stretch goals (added for this guide):

1. Run `cat app.log` again after replacing one `>>` with `>`: what happened to the other lines?
2. `chmod 600 notes.txt`, then check the permissions with `ls -l notes.txt`.
3. Install Nginx (`sudo apt update`, `sudo apt install nginx`), check it with `sudo systemctl status nginx` and `curl -I http://localhost`, then follow its access log with `sudo tail -f /var/log/nginx/access.log` while you refresh the page.

## Revision cheat sheet

The notes' 15 key takeaways:

1. Hardware includes the CPU, RAM and storage. The OS is software that manages those resources.
2. The kernel is the core of an OS. Linux is the name of an open-source kernel.
3. Ubuntu is a complete Linux distribution built around the Linux kernel.
4. GNU provides many important free-software tools used by Linux distributions. Bash is a GNU shell.
5. A terminal is the interface; a shell interprets commands; Bash is one kind of shell.
6. `/` is the filesystem root. `/root` is a user's home directory for the root administrator.
7. File permissions use read (r), write (w) and execute (x), with numeric values 4, 2 and 1.
8. A process is a running program. A thread is an execution unit within a process.
9. Threads in one process generally share the process's memory, but each thread has its own stack and execution state.
10. The OS scheduler decides which runnable threads get CPU time.
11. Concurrency means tasks make progress over overlapping periods; parallelism means actual simultaneous execution.
12. Virtual memory gives processes virtual address spaces; it is not the same thing as physical RAM.
13. Linux can reclaim memory, use swap and invoke the OOM mechanism under severe memory pressure.
14. `systemctl` manages systemd services. Nginx is commonly used as a web server and reverse proxy.
15. `sudo`, `echo`, `tee`, `curl` and `tail` are useful command-line tools for system administration and DevOps.

Quick lookup:

| I want to… | Command |
| --- | --- |
| Know which distro and kernel | `cat /etc/os-release`, `uname -r` |
| Know where I am, see everything here | `pwd`, `ls -la` |
| Read the end of a log, live | `tail -f app.log` |
| Search a log | `grep 'error' app.log` |
| Write, append, write as root | `>`, `>>`, `\| sudo tee -a file` |
| Set a variable, share it with programs | `NAME="x"`, `export APP_ENV="production"` |
| See the environment, the last exit code | `env`, `echo $?` |
| Make a script runnable | `chmod +x script.sh` then `./script.sh` |
| Debug a script | `bash -x script.sh`, `bash -n script.sh`, `shellcheck script.sh` |
| Rename every .txt to .log | `for f in *.txt; do mv -- "$f" "${f%.txt}.log"; done` |
| Check a file exists | `[ -f "$FILE" ]` (`-d` folder, `-e` anything) |
| Save output and errors | `cmd > out.log 2>&1` |
| Get a value from a function | `result=$(my_func)` |
| Stop a script on errors | `set -euo pipefail` |
| Lock a secret file | `chmod 600 file` |
| See the default permissions for new files | `umask` (0002 gives files 664, 0022 gives 644) |
| See processes, find one, stop one | `ps aux`, `pgrep node`, `kill PID` |
| See CPU and memory live | `top` |
| See RAM and swap, disk, folder size | `free -h`, `df -h`, `du -sh dir` |
| Find the biggest folders | `du -sh /var/* \| sort -h` |
| Find zombie and stopped processes | `ps -eo pid,stat,comm` (look for `Z` and `T`) |
| Manage a service | `sudo systemctl status/start/stop/restart/enable nginx` |
| Test a website | `curl -I url`, `curl -v url` |
| Schedule a job, list jobs | `crontab -e` (`0 2 * * * /opt/job.sh`), `crontab -l` |
| Install a package | `sudo apt update && sudo apt install nginx` |
