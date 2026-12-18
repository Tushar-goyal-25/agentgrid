# agentgrid

See every coding agent at once, tiled live in one terminal window: Claude Code, Codex,
Gemini CLI, Aider, or anything else that runs in a terminal.

Keep working in as many terminal windows as you like. Every Claude Code and Codex
session open in them gets a tile here on its own, following its work live, so one
window shows what every agent is doing. Claude Code background agents (`claude --bg`)
get a tile you can type into, and any other agent can be started right in the grid.
Pick which agents show with the command key then `a`.

Switch between tiles with the arrow keys, Tab, Shift+arrows or a click, and open the sub-agents an agent has
started. Quitting agentgrid closes the view: your agents keep running.


## The app

`agentgrid-app` opens agentgrid in a window of its own, where every tile is a real
terminal: type in a tile exactly as in that agent's own terminal window. Keys belong to
the tile you are in; the app's own keys all use ⌘.

| Keys | Does |
|---|---|
| ⌘1 to ⌘9, or a click | That tile |
| ⌘ arrows, ⌘[ ⌘] | The tile in that direction, previous / next |
| ⌘G / ⌘⇧M / ⌘↩ | Grid / main + side / full window |
| ⌘⇧↩, or Make main on a side tile | That agent to the main spot of main + side |
| ⌘T | Start an agent (claude, codex, claude --resume, a shell, anything) |
| ⌘L, or ← on an empty Claude input line | Every session, running and past, Claude and Codex: search, go to one, or open a past one in a new tile. ← here never opens Claude's own agent list, which would change the tile's session |
| ⌘⇧R, or ✎ on a tile | Rename the tile: Enter keeps it, Esc cancels, empty puts its own name back. The name stays with that conversation (in the history too) and when the app reopens; Claude Code and Codex keep their own names |
| ⌘W | Hide the tile (an agent started here is closed) |
| ⌘E | Blank tile for a picture-in-picture video |
| ⌘R, or ↻ | Redraw every tile, or one (also done by itself after a resize or when you come back) |
| ⌘⌫ | Delete the line being typed (as in Mac terminals) |
| ⌘+ / ⌘- | Bigger / smaller text |

Close the app and open it again and it carries on where you left it: the same tiles, the
same one focused. Background agents keep running meanwhile. Agents started in a tile stop
when the app closes, so they are opened again on their own conversation (`claude --resume`,
`codex resume`); anything with no conversation to go back to (a shell, another program)
is run again. A tile whose program had already ended is not brought back, nor a background
agent that stopped while the app was closed: both stay in the session list (⌘L). What
was on screen is kept in `~/.config/agentgrid/tiles.json`.

Notifications (🔔 or ⌘,): a Mac notification when an agent needs you, finishes or
fails while you are in another app (click it to go to that tile), and the same on
your phone through [ntfy](https://ntfy.sh), a free app with no account. Turn on "On my
phone", scan the code with the phone, and it subscribes to a private random topic.
What is sent is only an agent's name and what happened; you can use your own ntfy
server instead of ntfy.sh.

Drop a file on a tile and its path goes to that agent. Outlines are each session's own
colour, yellow when it needs you and red when it failed (a finished one keeps its colour). A session already
open in another window is shown read-only, with a button to go to that window; Codex
sessions get a box to queue a message.

From a clone: `npm install`, then `npm run app` (or `npm link` once, then
`agentgrid-app` from anywhere). If Electron's download was skipped, run
`node node_modules/electron/install.js`.

No admin rights needed: `npm run make-app` puts `agentgrid.app` in your own
`~/Applications` folder. Open it once with `open ~/Applications/agentgrid.app`, then
right-click its Dock icon, Options, Keep in Dock (Spotlight does not always index that folder).
(Only `npm link` needs admin rights where Node is installed system-wide.) Use this app
for notifications: macOS refuses them to the plain Electron that `npm run app` runs,
and lists this one as agentgrid in System Settings → Notifications. It reads
agentgrid's code from the clone, so after a `git pull` just restart it; run
`npm run make-app` again only when Electron itself was updated.

## Install

```sh
git clone https://github.com/Tushar-goyal-25/agentgrid.git
cd agentgrid
npm install
npm link          # puts agentgrid and agentgrid-app on your PATH
```

Without `npm link` (it needs admin rights where Node is installed system-wide), run
`npm start` for the terminal grid or `npm run app` for the app from the clone.

Needs Node 20 or later and macOS or Linux. On Linux, `npm install` compiles node-pty, so
you also need Python 3, make and a C++ compiler. Claude Code (with `claude agents`) is
needed only to see its background agents.

## Try it without Claude Code

```sh
agentgrid --demo        # four stand-in agents
agentgrid --demo 8      # eight, all in one window
agentgrid --demo 8 --tiles 6   # six here, the rest in a second window
```

## Use

```sh
agentgrid                     # every background agent
agentgrid --cwd ~/code/app    # only agents started under that folder
agentgrid --view main         # focused agent large, the rest in a side column
agentgrid --pip               # keep one tile empty for a picture-in-picture video
```

Every new agent gets a tile in the same window, and the grid re-tiles to fit. Only when
another tile would be too small to read (under 30 columns by 6 rows) does agentgrid open
another window for the rest, in Apple Terminal and iTerm2. For other terminals, tell it
how with `--window-cmd`, or use `--one-window` and page with the keys. To cap the tiles
in a window yourself, pass `--tiles <n>`.

### How tiles show agents

A Claude Code background agent's tile is the session itself: the same live screen you
would get in its own terminal window, drawn by Claude at the tile's size. Type in it as
you would there. On an empty input line, ← moves to the tile on the left (in Claude it
would leave for the agent list, and the tile would change session).

If that session is already open in another window, two screens on one session scramble
each other, so the tile instead follows the conversation read-only and says where it is
open. Close it there and the tile becomes the live session. `--transcripts` shows every
background agent this read-only way, with a message box to send from.

Sessions that can't be opened from here are followed from their transcript, every
prompt, reply and tool call as it happens:

- **Codex:** type in the tile's box and press Enter; the message is queued
  (`codex queue`) and Codex takes it next. A Codex session counts as open while it has
  written something in the last 15 minutes.
- **Claude Code in its own window:** Enter brings that window to the front.

One session is only ever open in one place. If a background agent is already open in
another window, agentgrid brings that window forward rather than opening a second copy,
and if Claude Code reports the same session open in two windows, it gets one tile and
a warning. Bringing a window forward works in Apple Terminal and iTerm2 (macOS asks once
for permission).

The command key then `a` lists every agent found. Tick the ones to show; agentgrid
remembers the choice next time. `--no-bg`, `--no-claude` and `--no-codex` leave out a
whole kind.

### Colours

Each session's outline has its own colour while it works. It turns yellow when the
agent needs you and red when it failed; a finished agent keeps its own colour. The selected tile is
drawn in heavy lines.

## Starting agents here

Press the command key then `c` and type any command: `codex`, `codex resume --last`,
`gemini`, `aider`, even a plain shell. It starts in a new tile right away. Or start them
with the grid:

```sh
agentgrid --run codex --run "gemini"     # beside your Claude Code agents
agentgrid --no-claude --no-codex --run gemini   # only the agents you list
```

The command key then `x` closes one you started. These are the one exception to
"agents keep running": they run inside agentgrid, so they stop when it quits (it asks
first).

### Blank tile for a video

In the app (⌘E or the Blank tile button) it is always the same small 16:9 rectangle,
400 × 225, about a picture-in-picture video's size, in the bottom-right corner, and the
tiles fit around it with nothing left empty. In the grid the bottom row takes its
height and its tiles sit to its left; in main + side the side column's tiles share the
height above it. Where the tiles above it are wider than the video (one row of tiles,
or a wide side column), the blank widens to line up with them.

In the terminal grid:
`--pip` keeps the last slot in the grid empty: bottom right in the grid view, bottom of
the side column in the main view. Drag a picture-in-picture video over it and it covers
no agent. It is never bigger than one ordinary tile: the agents take the rest of the
space. Turn it on or off while running with the command key then `e`.

It only applies to the window you start it in, and it steps aside when the window is
too short for every agent to keep a readable tile.

## Keys

The command key is `ctrl-\` unless you pass `--leader`. Press it, then:

| Key | Does |
| --- | --- |
| `1`-`9`, `0` | Focus that tile |
| arrows, `h j k l` | Focus the tile in that direction |
| `n` / `p` | Next / previous agent |
| `w` | Next agent waiting for you |
| `z` | One agent fills the window, again to go back |
| `g` / `m` / space | Grid view / main + side view / cycle views |
| `m` in main + side | The selected agent takes the main spot (selecting or typing in a side tile never moves it) |
| `a` | Agent list: Enter goes to one, space shows or hides it |
| `v` | Claude Code's agent view in a tile: Enter on a session goes to its tile, the list stays put; a new task starts a new agent, which gets a tile |
| `o` | Open a background agent live, or jump to a session's window |
| `c` | Start any agent in a new tile |
| `x` | Hide the focused agent's tile (an agent you started here is closed) |
| `e` | Blank tile on or off |
| `s` / `S` | Focused agent's sub-agents, in this window / in another one |
| `b` | Back from sub-agents |
| `]` / `[` | Next / previous window of agents |
| `u` / `d` | Scroll back / forward |
| `?` | All keys |
| `q` | Quit (your agents keep running) |

Arrows and Tab switch agent on a watched tile (one you started gets the arrows itself, so use Shift+arrows there); at an edge they go on to the next tile. Drag across text to copy it. Every
other key goes to the focused agent unchanged.

Run `agentgrid --help` for every option.

## Develop

```sh
npm install
npm test         # unit tests
npm run smoke    # runs the real program in a simulated terminal
npm run demo
```

## Licence

MIT
