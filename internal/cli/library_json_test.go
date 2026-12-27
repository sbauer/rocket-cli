package cli

import (
	"bytes"
	"encoding/json"
	"errors"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	rocket "github.com/sbauer/go-rocket"
)

const libraryFixtureReplayID = "6796016C49C6091B582FE19D569E693D"

func runLibraryJSON(t *testing.T, args ...string) (libraryJSON, string, string) {
	t.Helper()
	out, diagnostics := runLibrary(t, 0, append([]string{"replays", "list", "--format", "json"}, args...)...)
	var result libraryJSON
	if err := json.Unmarshal([]byte(out), &result); err != nil {
		t.Fatalf("invalid JSON: %v\n%s", err, out)
	}
	return result, out, diagnostics
}

func pointer[T any](value T) *T { return &value }

func TestLibraryJSONEmpty(t *testing.T) {
	dir := t.TempDir()
	result, out, diagnostics := runLibraryJSON(t, "--dir", dir)
	if result.SchemaVersion != 1 || result.Directory != dir || diagnostics != "" ||
		!strings.Contains(out, `"replays": []`) || strings.Contains(out, "No replays found") {
		t.Fatalf("empty library: %s; %s", out, diagnostics)
	}
}

func TestLibraryJSON(t *testing.T) {
	dir := t.TempDir()
	// A zone other than UTC and a fraction of a second.
	now := time.Date(2026, 12, 20, 23, 14, 0, 500_000_000, time.FixedZone("", 2*60*60))
	bad := filepath.Join(dir, "bad.replay")
	if err := os.WriteFile(bad, []byte("invalid"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(bad, now, now); err != nil {
		t.Fatal(err)
	}
	good := copyLibraryReplay(t, dir, "good.replay", now.Add(-time.Hour))
	copyLibraryReplay(t, dir, "tie.replay", now.Add(-time.Hour))

	// The directory is absolute even when --dir is not.
	t.Chdir(dir)
	directory, err := filepath.Abs(".")
	if err != nil {
		t.Fatal(err)
	}
	result, out, diagnostics := runLibraryJSON(t, "--dir", ".")
	if result.Directory != directory || len(result.Replays) != 3 {
		t.Fatalf("unexpected library: %s", out)
	}
	for i, name := range []string{"bad.replay", "good.replay", "tie.replay"} {
		entry := result.Replays[i]
		if entry.Position != i+1 || entry.File != name || entry.Path != filepath.Join(directory, name) {
			t.Errorf("replay %d = %+v, want %s", i+1, entry, name)
		}
	}

	unreadable := result.Replays[0]
	if unreadable.Error == nil || !strings.Contains(*unreadable.Error, "bad.replay") {
		t.Fatalf("unreadable replay has no reason: %s", out)
	}
	if want := (libraryReplayJSON{
		Position: 1, Path: unreadable.Path, File: "bad.replay", Modified: pointer("2026-12-20T21:14:00Z"),
		Status: "unreadable", Error: unreadable.Error, Players: []playerJSON{},
	}); !reflect.DeepEqual(unreadable, want) {
		t.Errorf("unreadable replay = %+v, want %+v", unreadable, want)
	}
	if strings.Count(out, `"replay_id": null`) != 1 {
		t.Errorf("unreadable replay ID is not null: %s", out)
	}

	replay, err := parseReplay(good, 0, false)
	if err != nil {
		t.Fatal(err)
	}
	match, err := replay.MatchData()
	if err != nil {
		t.Fatal(err)
	}
	if want := (libraryReplayJSON{
		Position: 2, Path: result.Replays[1].Path, File: "good.replay", Modified: pointer("2026-12-20T20:14:00Z"),
		Status: "ok", ReplayID: pointer(libraryFixtureReplayID), Date: &match.Date,
		MapName: pointer("UF_Day_P"), MatchType: pointer("Private"),
		BlueScore: match.Team0Score, BlueScoreDerived: match.Team0ScoreDerived,
		OrangeScore: match.Team1Score, OrangeScoreDerived: match.Team1ScoreDerived,
		LengthSeconds: pointer(8), SavedBy: &match.PlayerName, SavedByTeam: pointer(int32(1)),
		Players: newSummaryJSON(replay, match).Match.Players,
	}); len(want.Players) != 1 || !reflect.DeepEqual(result.Replays[1], want) {
		t.Errorf("good replay = %+v, want %+v", result.Replays[1], want)
	}
	if !strings.Contains(out, `"name": null`) {
		t.Errorf("missing name is not null: %s", out)
	}

	_, tableDiagnostics := runLibrary(t, 0, "replays", "list", "--dir", ".")
	if diagnostics == "" || diagnostics != tableDiagnostics {
		t.Errorf("diagnostics = %q, want those of the table %q", diagnostics, tableDiagnostics)
	}
}

func TestLibraryJSONReplayID(t *testing.T) {
	dir := t.TempDir()
	modified := time.Now().Truncate(time.Second)
	original := copyLibraryReplay(t, dir, "original.replay", modified)
	data, err := os.ReadFile(original)
	if err != nil {
		t.Fatal(err)
	}
	const otherID = "0796016C49C6091B582FE19D569E693D"
	// Change only the Id value or property name, leaving MatchGuid intact.
	for _, variant := range []struct{ file, from, to string }{
		{"other.replay", libraryFixtureReplayID + "\x00", otherID + "\x00"},
		{"missing.replay", "\x03\x00\x00\x00Id\x00", "\x03\x00\x00\x00XX\x00"},
	} {
		if bytes.Count(data, []byte(variant.from)) != 1 {
			t.Fatalf("unexpected fixture contents for %s", variant.file)
		}
		contents := bytes.Replace(data, []byte(variant.from), []byte(variant.to), 1)
		if err := os.WriteFile(filepath.Join(dir, variant.file), contents, 0600); err != nil {
			t.Fatal(err)
		}
	}

	// The fixture edits invalidate the header CRC.
	result, out, diagnostics := runLibraryJSON(t, "--crc", "never", "--dir", dir)
	if len(result.Replays) != 3 || diagnostics != "" || strings.Count(out, `"replay_id": null`) != 1 {
		t.Fatalf("unexpected library: %s; %s", out, diagnostics)
	}
	want := map[string]*string{
		"original.replay": pointer(libraryFixtureReplayID),
		"other.replay":    pointer(otherID),
		"missing.replay":  nil,
	}
	for _, entry := range result.Replays {
		id, ok := want[entry.File]
		if !ok || entry.Status != "ok" || !reflect.DeepEqual(entry.ReplayID, id) {
			t.Fatalf("unexpected replay ID in %s", out)
		}
	}

	destination := t.TempDir()
	moved := filepath.Join(destination, "renamed.replay")
	if err := os.Rename(original, moved); err != nil {
		t.Fatal(err)
	}
	result, out, diagnostics = runLibraryJSON(t, "--dir", destination)
	if len(result.Replays) != 1 || diagnostics != "" {
		t.Fatalf("unexpected library after move: %s; %s", out, diagnostics)
	}
	entry := result.Replays[0]
	if entry.Path != moved || entry.Status != "ok" ||
		!reflect.DeepEqual(entry.ReplayID, want["original.replay"]) {
		t.Fatalf("moving and renaming changed the replay identity: %s", out)
	}
	after, err := os.ReadFile(moved)
	if err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(moved)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(after, data) || !info.ModTime().Equal(modified) {
		t.Fatal("library listing modified replay contents or modification time")
	}
}

func TestLibraryJSONMetadata(t *testing.T) {
	property := func(value any) *rocket.Property { return &rocket.Property{Value: value} }
	tests := []struct {
		name       string
		properties map[string]*rocket.Property
		want       libraryReplayJSON
	}{
		{name: "nothing recorded"},
		{
			name: "one score",
			properties: map[string]*rocket.Property{
				"Team1Score": property(int32(3)),
			},
			want: libraryReplayJSON{
				BlueScore: pointer(int32(0)), BlueScoreDerived: true, OrangeScore: pointer(int32(3)),
				Winner: pointer(int32(1)), WinnerDerived: true,
			},
		},
		{
			name: "one score of zero",
			properties: map[string]*rocket.Property{
				"Team1Score": property(int32(0)),
			},
			want: libraryReplayJSON{OrangeScore: pointer(int32(0))},
		},
		{
			name: "zero and empty values",
			properties: map[string]*rocket.Property{
				"Id": property(""), "Date": property(""), "MapName": property(""), "MatchType": property(""),
				"Team0Score": property(int32(0)), "Team1Score": property(int32(0)),
			},
			want: libraryReplayJSON{
				Date: pointer(""), MapName: pointer(""), MatchType: pointer(""),
				BlueScore: pointer(int32(0)), OrangeScore: pointer(int32(0)),
			},
		},
		{
			name: "derived score",
			properties: map[string]*rocket.Property{
				"Team0Score": property(int32(2)),
				"Goals":      {Type: "ArrayProperty", Groups: []*rocket.PropertyGroup{}},
			},
			want: libraryReplayJSON{
				BlueScore: pointer(int32(2)), OrangeScore: pointer(int32(0)), OrangeScoreDerived: true,
				Winner: pointer(int32(0)), WinnerDerived: true,
			},
		},
		{
			name: "no winner",
			properties: map[string]*rocket.Property{
				"WinningTeam": property(int32(-1)), "bForfeit": property(false), "TeamSize": property(int32(0)),
			},
			want: libraryReplayJSON{Forfeit: pointer(false), TeamSize: pointer(int32(0))},
		},
		{
			name: "forfeit",
			properties: map[string]*rocket.Property{
				"WinningTeam": property(int32(1)), "bForfeit": property(true), "TeamSize": property(int32(2)),
				"Team0Score": property(int32(3)), "Team1Score": property(int32(1)),
			},
			want: libraryReplayJSON{
				BlueScore: pointer(int32(3)), OrangeScore: pointer(int32(1)),
				Winner: pointer(int32(1)), Forfeit: pointer(true), TeamSize: pointer(int32(2)),
			},
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			match, err := (&rocket.Replay{Properties: test.properties}).MatchData()
			if err != nil {
				t.Fatal(err)
			}
			got := newLibraryReplayJSON(1, libraryReplay{path: "a.replay"},
				replayMetadata{properties: test.properties, match: match}, nil)
			test.want.Position, test.want.Path, test.want.File, test.want.Status = 1, "a.replay", "a.replay", "ok"
			test.want.Players = []playerJSON{}
			if !reflect.DeepEqual(got, test.want) {
				t.Errorf("entry = %+v, want %+v", got, test.want)
			}
		})
	}
	t.Run("metadata error keeps nothing", func(t *testing.T) {
		got := newLibraryReplayJSON(1, libraryReplay{path: "a.replay"},
			replayMetadata{name: pointer("My match")}, errors.New("bad match data"))
		if got.Status != "unreadable" || got.Error == nil || *got.Error != "bad match data" || got.Name != nil || got.Players == nil {
			t.Errorf("entry = %+v", got)
		}
	})
}

func TestLibraryJSONControlCharacters(t *testing.T) {
	t.Run("replay name", func(t *testing.T) {
		dir := t.TempDir()
		const name = "My\x1b[31m\n\"match\""
		setReplayName(t, copyLibraryReplay(t, dir, "one.replay", time.Now()), name)
		result, out, diagnostics := runLibraryJSON(t, "--crc", "never", "--dir", dir)
		if diagnostics != "" || strings.ContainsRune(out, '\x1b') {
			t.Fatalf("unescaped output %q; diagnostics %q", out, diagnostics)
		}
		if got := result.Replays[0].Name; got == nil || *got != name {
			t.Fatalf("name did not survive JSON: %q", out)
		}
	})
	t.Run("filename", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("Windows filenames cannot contain control characters")
		}
		dir := t.TempDir()
		const name = "a\x1b\nb.replay"
		path := copyLibraryReplay(t, dir, name, time.Now())
		result, out, _ := runLibraryJSON(t, "--dir", dir)
		if strings.ContainsRune(out, '\x1b') || result.Replays[0].File != name || result.Replays[0].Path != path {
			t.Fatalf("filename did not survive JSON: %q", out)
		}
	})
	t.Run("error", func(t *testing.T) {
		dir := t.TempDir()
		copyMalformedPropertyTypeReplay(t, dir, "malformed.replay")
		result, out, diagnostics := runLibraryJSON(t, "--dir", dir)
		if strings.ContainsRune(out+diagnostics, '\x1b') || !strings.Contains(out, `\u001b`) ||
			!strings.Contains(diagnostics, `\x1b`) || result.Replays[0].Status != "unreadable" {
			t.Fatalf("unescaped error: %q; %q", out, diagnostics)
		}
	})
}

func TestLibraryJSONBrokenSymlink(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("symlinks may need extra rights on Windows")
	}
	dir := t.TempDir()
	if err := os.Symlink(filepath.Join(dir, "missing"), filepath.Join(dir, "broken.replay")); err != nil {
		t.Fatal(err)
	}
	result, out, diagnostics := runLibraryJSON(t, "--dir", dir)
	if len(result.Replays) != 1 || result.Replays[0].Status != "unreadable" || result.Replays[0].Error == nil ||
		!strings.Contains(out, `"modified": null`) || !strings.Contains(diagnostics, "broken.replay") {
		t.Fatalf("broken symlink: %s; %s", out, diagnostics)
	}
}

func TestLibraryJSONErrors(t *testing.T) {
	dir := t.TempDir()
	out, diagnostics := runLibrary(t, 2, "replays", "list", "--format", "xml", "--dir", dir)
	if out != "" || !strings.Contains(diagnostics, `invalid --format "xml" (want table or json)`) {
		t.Fatalf("invalid format: %q; %q", out, diagnostics)
	}
	if out, _ := runLibrary(t, 1, "replays", "list", "--format", "json", "--dir", filepath.Join(dir, "missing")); out != "" {
		t.Fatalf("missing directory wrote %q", out)
	}
	if err := replays([]string{"list", "--format", "json", "--dir", dir}, failingWriter{}, &bytes.Buffer{}); !errors.Is(err, errWrite) {
		t.Fatalf("write error = %v", err)
	}
}

func TestLengthSeconds(t *testing.T) {
	nan, inf := float32(math.NaN()), float32(math.Inf(1))
	keyframes := func(values ...rocket.Keyframe) []*rocket.Keyframe {
		result := make([]*rocket.Keyframe, len(values))
		for i := range values {
			result[i] = &values[i]
		}
		return result
	}
	tests := []struct {
		name      string
		keyframes []*rocket.Keyframe
		frames    *int32
		fps       *float32
		want      *int
	}{
		{name: "nothing recorded"},
		{name: "no frames", frames: pointer(int32(0)), fps: pointer(float32(30))},
		{name: "negative frames", frames: pointer(int32(-1)), fps: pointer(float32(30))},
		{name: "no frame rate", frames: pointer(int32(300))},
		{name: "frame rate of zero", frames: pointer(int32(300)), fps: pointer(float32(0))},
		{name: "frame rate is not a number", frames: pointer(int32(300)), fps: &nan},
		{name: "frame rate is infinite", frames: pointer(int32(300)), fps: &inf},
		{name: "too long", frames: pointer(int32(math.MaxInt32)), fps: pointer(float32(1e-9))},
		{name: "no keyframes", frames: pointer(int32(300)), fps: pointer(float32(30)), want: pointer(10)},
		{
			name: "one keyframe", frames: pointer(int32(248)), fps: pointer(float32(30)), want: pointer(8),
			keyframes: keyframes(rocket.Keyframe{Time: 90}),
		},
		{
			// 6000 frames at 30 per second would be 200 seconds.
			name: "keyframe times count", frames: pointer(int32(6000)), fps: pointer(float32(30)), want: pointer(305),
			keyframes: keyframes(rocket.Keyframe{Time: 20}, rocket.Keyframe{Time: 170, Frame: 2900}, rocket.Keyframe{Time: 320, Frame: 5850}),
		},
		{
			name: "keyframe after the last frame", frames: pointer(int32(30)), fps: pointer(float32(30)), want: pointer(12),
			keyframes: keyframes(rocket.Keyframe{Time: 3}, rocket.Keyframe{Time: 15, Frame: 300}),
		},
		{
			name: "keyframe before the first frame", frames: pointer(int32(248)), fps: pointer(float32(30)),
			keyframes: keyframes(rocket.Keyframe{Time: 90, Frame: math.MinInt32}),
		},
		{
			name: "frames before the first keyframe", frames: pointer(int32(248)), fps: pointer(float32(30)), want: pointer(8),
			keyframes: keyframes(rocket.Keyframe{Time: 90, Frame: 200}),
		},
		{
			name: "keyframe times go back a little", frames: pointer(int32(300)), fps: pointer(float32(30)),
			keyframes: keyframes(rocket.Keyframe{Time: 90}, rocket.Keyframe{Time: 85, Frame: 100}),
		},
		{
			name: "keyframe frames go back", frames: pointer(int32(300)), fps: pointer(float32(30)),
			keyframes: keyframes(rocket.Keyframe{Frame: 100}, rocket.Keyframe{Time: 5, Frame: 50}),
		},
		{
			name: "keyframes go back", frames: pointer(int32(300)), fps: pointer(float32(30)),
			keyframes: keyframes(rocket.Keyframe{Time: 90}, rocket.Keyframe{Time: 10, Frame: 290}),
		},
		{
			name: "keyframe time is not a number", frames: pointer(int32(300)), fps: pointer(float32(30)),
			keyframes: keyframes(rocket.Keyframe{}, rocket.Keyframe{Time: nan, Frame: 290}),
		},
		{
			name: "keyframe time is infinite", frames: pointer(int32(300)), fps: pointer(float32(30)),
			keyframes: keyframes(rocket.Keyframe{}, rocket.Keyframe{Time: inf, Frame: 290}),
		},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got := lengthSeconds(test.keyframes, rocket.MatchData{NumFrames: test.frames, RecordFPS: test.fps})
			if !reflect.DeepEqual(got, test.want) {
				t.Errorf("length = %v, want %v", show(got), show(test.want))
			}
		})
	}
}

func TestSavedByTeam(t *testing.T) {
	blue, orange, none := pointer(int32(0)), pointer(int32(1)), pointer(int32(-1))
	player := func(name string, team *int32) rocket.PlayerStat { return rocket.PlayerStat{Name: name, Team: team} }
	tests := []struct {
		name        string
		savedBy     string
		recorded    *int32
		players     []rocket.PlayerStat
		want        *int32
		wantDerived bool
	}{
		{name: "nothing recorded"},
		{name: "recorded", savedBy: "Alex", recorded: orange, players: []rocket.PlayerStat{player("Alex", blue)}, want: orange},
		{name: "recorded without a team", savedBy: "Alex", recorded: none, players: []rocket.PlayerStat{player("Alex", blue)}},
		{
			name: "found by name", savedBy: "Alex", want: blue, wantDerived: true,
			players: []rocket.PlayerStat{player("Nova", orange), player("Alex", blue)},
		},
		{name: "two players with the name", savedBy: "Alex", players: []rocket.PlayerStat{player("Alex", blue), player("Alex", orange)}},
		{name: "not in the match", savedBy: "Alex", players: []rocket.PlayerStat{player("Nova", orange)}},
		{name: "player without a team", savedBy: "Alex", players: []rocket.PlayerStat{player("Alex", nil)}},
		{name: "player not on a team", savedBy: "Alex", players: []rocket.PlayerStat{player("Alex", none)}},
		{name: "empty names do not match", players: []rocket.PlayerStat{player("", blue)}},
	}
	for _, test := range tests {
		t.Run(test.name, func(t *testing.T) {
			got, derived := savedByTeam(rocket.MatchData{
				PlayerName: test.savedBy, PrimaryPlayerTeam: test.recorded, PlayerStats: test.players,
			})
			if !reflect.DeepEqual(got, test.want) || derived != test.wantDerived {
				t.Errorf("team = %v, %t, want %v, %t", show(got), derived, show(test.want), test.wantDerived)
			}
		})
	}
}

func show[T any](value *T) any {
	if value == nil {
		return nil
	}
	return *value
}
