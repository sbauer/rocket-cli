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
      "replay_id": "6796016C49C6091B582FE19D569E693D",
      "name": null,
      "date": "2026-12-20 21-14-00",
      "map": "street_p",
      "match_type": "Online",
      "team_size": 1,
      "length_seconds": 372,
      "blue_score": 2,
      "blue_score_derived": false,
      "orange_score": 1,
      "orange_score_derived": false,
      "winner": 0,
      "winner_derived": true,
      "forfeit": null,
      "saved_by": "Player 1",
      "saved_by_team": 0,
      "saved_by_team_derived": true,
      "players": [
        {
          "name": "Player 1",
          "team": 0,
          "score": 320,
          "goals": 2,
          "assists": 0,
          "saves": 1,
          "shots": 4,
          "is_bot": false,
          "platform": "OnlinePlatform_Steam",
          "online_id": "1234567890",
          "epic_account_id": null
        }
      ]
    }
  ]
}
```

- New fields can be added without a new `schema_version`, so ignore the ones you
  do not know.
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
- `replay_id` is Rocket League's embedded replay `Id` as a string. It
  identifies the recording, not the match or a player, and does not change
  when the file is renamed or moved. It is `null` if the ID is missing or
  empty, or if the replay is unreadable. No substitute ID is generated.
- `name` is the saved `ReplayName`. `date` is the recorded string; no timezone
  is assumed. `name`, `date`, `map`, `match_type`, `team_size`, `blue_score`,
  `orange_score`, `forfeit`, and `saved_by` are `null` when the replay does not
  record them, distinct from a recorded empty string, zero, or false. The
  exception is a score that go-rocket can infer.
- `blue_score_derived` and `orange_score_derived` are `true` for a score that
  go-rocket inferred, either from the goals or, when no goals are recorded, as
  `0` because only the other team has a score above zero.
- `length_seconds` is about how long the match took, in whole seconds. It is an
  estimate from the keyframes, and includes the parts that the recording skips,
  such as goal replays. `rocket cast` leaves those out, so it plays for less
  time. It is `null` if the replay has no frames or not enough information.
- `winner` is `0` for Blue, `1` for Orange, and `null` if no team won or the
  winner is unknown. `summary` instead gives the recorded value, which can be
  `-1`. `winner_derived` is `true` if go-rocket inferred it from the scores.
- `saved_by` is the name of the player who saved the replay, and
  `saved_by_team` is that player's team. `saved_by_team_derived` is `true` if the
  replay does not record the team and it comes from the only player in `players`
  with that name. If neither gives a team, it is `null`.
- `players` has the same fields as in the [summary](#summary-json). It is empty
  when the replay does not record any players.

An unreadable replay stays in the list at its position. Its metadata fields are
`null`, its `_derived` fields are `false`, and `players` is empty. The exit status is still 0. If the
directory cannot be found or read, the command exits 1 and emits no JSON.

Strings hold the recorded text, with control characters as JSON requires them
(ESC is `\u001b`). Escape them before showing decoded text in a terminal.
Bytes of a filename that are not valid UTF-8 become U+FFFD, so the `path` of
such a file does not open it.
