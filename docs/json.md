# Summary JSON

Run `rocket summary --format json match.replay`. The command writes one
indented JSON object and a newline to stdout; diagnostics go to stderr.

The versioned contract has `schema_version: 1`, `metadata`, and `match`:

- `metadata` contains `class_name`, `engine_version`, `licensee_version`,
  `net_version`, `levels`, `keyframes` (`time`, `frame`, `position`), and
  `tickmarks` (`frame`, `description`). Keyframe position is the library's
  serialized replay offset, not an actor's spatial position.
- `match` contains `map`, `date`, `match_type`, `team_size`, `winner`,
  `winner_derived`, `teams`, `players`, `goals`, and `highlights`.
- Teams have `index`, `name`, `score`, `score_derived`, `is_winner`,
  `winner_derived`, and `players` (names).
- Players have `name`, `team`, `score`, `goals`, `assists`, `saves`, `shots`,
  `is_bot`, `platform`, `online_id`, and `epic_account_id`.
- Goals have `frame`, `player`, and `team`. Highlights have `frame`, `car`,
  `ball`, and `goal_actor`.

Absent optional scalar fields are `null`, distinct from recorded zero, false,
or empty string. Collections are always arrays, including empty arrays when
unavailable. Team indices 0 and 1 represent Blue and Orange. Derived results
come from go-rocket and are explicitly flagged.

`online_id` is a decimal **string**, preserving unsigned 64-bit identifiers in
clients such as JavaScript. `epic_account_id` is also a string, and
`null` when the recorded ID is empty. Replay dates remain the original string;
no timezone is assumed.

Raw network bytes and untyped property maps are intentionally not part of this
summary contract. Parse/data/encoding failures exit 1, usage errors exit 2,
and successful commands exit 0. Failed parsing emits no JSON.

# Library JSON

Run `rocket replays list --format json`. The command writes one indented JSON
object and a newline to stdout. Diagnostics go to stderr, as they do for the
table.

```json
{
  "schema_version": 1,
  "directory": "/abs/TAGame/Demos",
  "replays": [
    {
      "position": 1,
      "path": "/abs/TAGame/Demos/a.replay",
      "file": "a.replay",
      "modified": "2026-12-20T21:14:00Z",
      "status": "ok",
      "error": null,
      "name": null,
      "date": "2026-12-20 21-14-00",
      "map": "street_p",
      "match_type": "Online",
      "blue_score": 2,
      "blue_score_derived": false,
      "orange_score": 1,
      "orange_score_derived": false
    }
  ]
}
```

- `directory` is the absolute path of the library. `replays` is always an
  array, and is empty for an empty library.
- `position` is the 1-based position that `summary` and `cast` accept. The order
  is that of the table: newest modification time first, then filename.
  Positions can change when files change; `path` identifies a file.
- `path` is absolute and `file` is its last element.
- `modified` is the file's modification time in RFC 3339 format, in UTC and in
  whole seconds. The order uses the full precision of the file system. It is
  `null` if the file could not be inspected, for example a broken symlink.
- `status` is `ok` or `unreadable`. `error` is the reason for an unreadable
  replay, and `null` otherwise.
- `name` is the saved `ReplayName`. `date` is the recorded string; no timezone
  is assumed. `name`, `date`, `map`, `match_type`, `blue_score`, and
  `orange_score` are `null` when the replay does not record them, distinct from
  a recorded empty string or zero. The exception is a score that go-rocket can
  infer.
- `blue_score_derived` and `orange_score_derived` are `true` for a score that
  go-rocket inferred, either from the goals or, when no goals are recorded, as
  `0` because only the other team has a score above zero.

An unreadable replay stays in the list at its position. Its metadata fields are
`null` and its `_derived` fields are `false`. The exit status is still 0. If the
directory cannot be found or read, the command exits 1 and emits no JSON.

Strings hold the recorded text, with control characters as JSON requires them
(ESC is `\u001b`). Escape them before showing decoded text in a terminal.
Bytes of a filename that are not valid UTF-8 become U+FFFD, so the `path` of
such a file does not open it.
