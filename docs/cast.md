# Match pages

`rocket cast match.replay` writes `match.html` in the current directory: a web
page that plays the match from above or in 3D. Everything is in that one file, so it can
be opened from disk, sent to someone, or hosted anywhere. A content security
policy blocks all network requests from the page.

Use `-o file` to choose the page, and `--crc` or a [library
selector](../README.md#replay-library) as with `summary`. An existing page is
replaced only once the new one is completely written. The command refuses to
replace the replay itself.

With `-o -`, the page, video or [timeline](#timeline-json) goes to stdout
instead of a file. Then stderr gets only diagnostics, without the name of a file
or the progress of a video. Nothing goes out until the output is complete: a
video comes once the browser has made all of it, and is copied in parts instead
of being kept in memory. The command refuses a stdout that leads to the replay
itself. Use `-o ./-` for a file named `-`.

## What it shows

- Blue defends the left goal and orange the right one. In Hoops, circles show the
  rims.
- From above, cars are drawn about 2.4 times their real size and the ball 1.3 times, because
  they would be hard to see otherwise. Their positions are not changed.
- Higher objects are larger, and their shadows are further away.
- The clock is the game clock, which counts up in overtime.
- Beside the field, or below it in a narrow window, are the players of each team
  with their boost and their stats so far. Players without a car are dimmed, and
  leave the list after 10 seconds.
- Goals show who scored. The recorded celebration plays unless you skip to the
  kickoff.
- Demolitions show who hit whom, and a ring where it happened.
- The page has play and pause, a scrubber, and speeds from 0.25x to 4x. It
  starts playing on load unless the system asks for reduced motion.
- Flags above the scrubber mark the goals. Selecting one shows the last 6 seconds
  before that goal.

## 3D

The 3D button shows the same moment in 3D, with the same score, players and
controls. It needs a browser with WebGL 2, and is drawn with
[Three.js](https://threejs.org/), which is part of the file.

![The 3D view: a car in front of the goal, seen from behind](cast-3d.png)

- **Broadcast** follows the ball from the side of the field. It draws cars 1.4
  times their real size. Everything else in 3D has its real size.
- **A player's name** follows that player's car and looks at the ball. After a
  demolition it waits for the next car.
- **Free** starts from the current camera. Drag to turn it, and scroll or pinch to
  zoom. Dragging in another camera also starts it.
- **Quality** changes the resolution, shadows, smooth edges and spectators, and
  High and Ultra make lights glow. Auto uses the best one that this computer
  draws smoothly.

The stadium has floodlights and a crowd that cheers after goals, glass walls and
goals or Hoops rims that glow in the team colors, and the boost pads of the
standard field, which lose their glow while taken.
Cars turn their wheels and leave smoke while boosting, a fast ball leaves a
trail, and goals and demolitions throw sparks.

The stadium, cars and ball are simple shapes, not the ones from the game. The
size of the field and goals is right, but the replay's arena and car bodies are
not shown. Arenas with other boost pads, such as Hoops, have none.

## Videos

`rocket cast --format mp4 match.replay` writes `match.mp4`, a video of the whole
match in 3D from the broadcast camera, with the score, clock, goals and
demolitions. There is no sound.

| `--quality` | Size | Pictures per second | A match of 6.5 minutes |
| --- | --- | --- | --- |
| `low` | 1280 × 720 | 30 | up to 150 MB |
| `medium` | 1920 × 1080 | 30 | up to 300 MB |
| `high` (default) | 1920 × 1080 | 60 | up to 500 MB |
| `ultra` | 3840 × 2160 | 60 | up to 1.7 GB |

This needs Chrome, Edge, Chromium, Brave or Firefox on the same computer, and
nothing else. The browser draws and encodes the video without a window, with an
empty profile of its own that is deleted afterwards. The replay stays on the
computer. Set `ROCKET_BROWSER` to the program of a browser to choose it.

How long it takes depends on the graphics card. `high` takes about a seventh as
long as the match on an Apple M4 Max.

## Timeline JSON

`rocket cast --format json match.replay` writes `match.json`: the timeline that
the page plays, as one line of JSON and a newline. Add `-o -` to write it to
stdout, for example to pipe it to another program. It is the same data as in the
page, so the movement, score, clock and events always agree with it. Options and
file handling are the same as for a page.

```json
{"version":1,"map":"EuroStadium_P","duration":51640,"players":[{"name":"Player 1","team":0}],
 "tracks":[{"kind":"car","player":0,"team":0,"end":51640,"t":[0,35],"p":[0,-4608,17,0,-4600,17],
 "q":[0,0,707,707,0,0,707,707],"v":[0,0,0,0,230,0]}],
 "score":[{"t":0,"blue":0,"orange":0}],"clock":[{"t":0,"seconds":300,"overtime":false}],
 "countdown":[],"phases":[],"boost":[],"stats":[],"goals":[],"demos":[],"cuts":[],
 "pads":[],"pickups":[]}
```

(Shortened and wrapped here.)

- `version` is the format of the timeline, now 1. Refuse a version you don't
  know, and ignore fields you don't know.
- Times are whole milliseconds of playback, from 0 to `duration`. Playback
  leaves out what the recording skips, such as goal replays; `cuts` lists those
  points.
- `map` is the arena's name in the game, such as `EuroStadium_P`.
- `players` have the `name` and the last known `team` of each player. Other
  entries refer to a player by its index in `players`. `team` is 0 for blue and
  1 for orange, and `null` if not known.
- Each track is the uninterrupted movement of one car or ball (`kind`), with
  `player` and `team` or `null`. It is on the field from its first time until
  just before `end`, or until the end of the match if `end` is `duration`. `t`
  has the times, and `p`, `v` and `q` have three positions (X, Y, Z in Unreal
  units), three velocities (in units per second) and four rotation components
  (an X, Y, Z, W quaternion times 1000) for each time.
- `score`, `clock`, `countdown`, `phases`, `boost` and `stats` are changes in
  time order, and each holds until the next one. Each entry has its time in `t`:
  - `score`: `blue` and `orange`.
  - `clock`: `seconds` and `overtime`. In overtime it counts up.
  - `countdown`: the `number` shown before a kickoff, such as 3, 2 or 1, and 0
    when it starts.
  - `phases`: the game's own `name` for that stage, such as `Countdown`, `Active`
    or `PostGoalScored`.
  - `boost`: `player`, `amount` from 0 to 100 with one decimal, and whether it is
    `active`: then it changes gradually to the player's next amount.
  - `stats`: `player`, with `score`, `goals`, `assists`, `saves` and `shots`.
- `goals` have `t`, `team`, the scorer's `name`, and `player`, which is `null` if
  the scorer is not in `players`. `demos` have `t`, `attacker` and `victim`.
  `cuts` have `t` and the `skipped` milliseconds.
- `pads` are the boost pads that cars took, with the game's `name` and `p`, an
  X, Y, Z estimate of where the pad is from where those cars were. It can be a
  few hundred units off. `pickups` are in time order, with `t`, `pad` (an index
  in `pads`), whether it is `taken`, and the `player` who took it or `null`.
  Every pad is there at the start, and each pickup holds until the next one of
  the same pad. A pad can be taken again without coming back first, when the
  recording missed that.
- Lists are arrays, also when empty.

Positions are rounded to whole units, and their times corrected by up to 0.1
seconds. The page fills in the movement between them as described
[below](#how-movement-is-filled-in).

## Keyboard

| Key | Action |
| --- | --- |
| Space | Play or pause |
| ← → | Go back or forward 5 seconds |
| Home, End | Go to the start or end |
| P, N | Go to the previous or next goal |
| S | Skip a celebration |
| < > | Play slower or faster |
| V | Switch between 2D and 3D |
| C | Next camera, in 3D |

## How movement is filled in

A replay has a position for each car and ball about every 35 to 70 ms, and the
page draws a smooth curve through all of them.

- **Times** of positions are corrected by up to 0.1 seconds, because the recorded
  times are not accurate enough for smooth movement.
- **Long gaps:** objects at rest send no positions. After more than 300 ms
  without one, an object that was at rest stays there until it has to move to
  arrive in time. One that was moving follows a curve.
- **Jumps** that nothing could make at that speed are shown as jumps.
- **Carried balls,** as in Gridiron and Spike Rush, move with the car, because
  the replay has no positions for them.
- **Goal replays** are not in the recording, so playback cuts across them.

## Limitations

- Dropshot and other arenas with another shape show the lines of the standard
  field, with a notice.
- Some replays, mostly old ones, have no boost amounts, stats or countdown. The
  page leaves those out.
- Boost amounts are estimates while a car is boosting, because the game only
  sends the amount when it stops.
- Demolitions are missing if the replay does not say who the attacker was.
- As with `frames`, a replay with unsupported network data is an error, and no
  page or file is written. So is a replay without movement.
