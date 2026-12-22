# Match pages

`rocket cast match.replay` writes `match.html` in the current directory: a web
page that plays the match from above or in 3D. Everything is in that one file, so it can
be opened from disk, sent to someone, or hosted anywhere. A content security
policy blocks all network requests from the page.

Use `-o file` to choose the page, and `--crc` or a [library
selector](../README.md#replay-library) as with `summary`. An existing page is
replaced only once the new one is completely written. The command refuses to
replace the replay itself.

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
controls. It needs a browser with WebGL 2.

![The 3D view: a car in front of the goal, seen from behind](cast-3d.png)

- **Broadcast** follows the ball from the side of the field. It draws cars 1.4
  times their real size. Everything else in 3D has its real size.
- **A player's name** follows that player's car and looks at the ball. After a
  demolition it waits for the next car.
- **Free** starts from the current camera. Drag to turn it, and scroll or pinch to
  zoom. Dragging in another camera also starts it.
- **Quality** changes the resolution, shadows, smooth edges and spectators. Auto
  uses the best one that this computer draws smoothly.

The stadium, cars and ball are simple shapes, not the ones from the game. The
size of the field and goals is right, but the replay's arena and car bodies are
not shown.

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

How long it takes depends on the graphics card. `high` takes about half as long
as the match on an Apple silicon Mac.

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
  page is written. So is a replay without movement.
