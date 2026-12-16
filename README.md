# agentgrid

See every coding agent at once, tiled live in one terminal window: Claude Code, Codex,
Gemini CLI, Aider, or anything else that runs in a terminal.

Each Claude Code agent you start with `claude --bg` (or `/bg` inside a session) gets its
own tile on its own. Any other agent you start from agentgrid gets one too.
You can type into any of them, switch between them with Shift+arrows or a click, and
open the sub-agents an agent has started. Quitting agentgrid closes the view; Claude
Code's background agents keep running.

## Install

```sh
npm install -g agentgrid
```

Needs Node 20 or later and macOS or Linux. Claude Code (with `claude agents`) is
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

### Codex and other agents

Press the command key then `c` and type any command: `codex`, `codex resume --last`,
`gemini`, `aider`, even a plain shell. It starts in a new tile right away. Or start them
with the grid:

```sh
agentgrid --run codex --run "gemini"     # beside your Claude Code agents
agentgrid --no-claude --run codex        # only the agents you list
```

The command key then `x` closes one you started. These agents run inside agentgrid, so
they stop when it quits (it asks first). Claude Code's background agents are separate
and keep running after you quit.

### Blank tile for a video

`--pip` keeps the last slot in the grid empty: bottom right in the grid view, bottom of
the side column in the main view. Drag a picture-in-picture video over it and it covers
no agent. Turn it on or off while running with the command key then `e`.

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
| `c` | Start any agent in a new tile |
| `x` | Close an agent you started here |
| `e` | Blank tile on or off |
| `s` / `S` | Focused agent's sub-agents, in another window / in this one |
| `b` | Back from sub-agents |
| `]` / `[` | Next / previous window of agents |
| `u` / `d` | Scroll back / forward |
| `?` | All keys |
| `q` | Quit (Claude Code background agents keep running) |

Shift+arrows switch agent without the command key. Drag across text to copy it. Every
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
