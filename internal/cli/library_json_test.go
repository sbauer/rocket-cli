package cli

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"runtime"
	"strings"
	"testing"
	"time"

	rocket "github.com/sbauer/go-rocket"
)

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
		Status: "unreadable", Error: unreadable.Error,
	}); !reflect.DeepEqual(unreadable, want) {
		t.Errorf("unreadable replay = %+v, want %+v", unreadable, want)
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
		Status: "ok", Date: &match.Date, MapName: pointer("UF_Day_P"), MatchType: pointer("Private"),
		BlueScore: match.Team0Score, BlueScoreDerived: match.Team0ScoreDerived,
		OrangeScore: match.Team1Score, OrangeScoreDerived: match.Team1ScoreDerived,
	}); !reflect.DeepEqual(result.Replays[1], want) {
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
				"Date": property(""), "MapName": property(""), "MatchType": property(""),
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
			if !reflect.DeepEqual(got, test.want) {
				t.Errorf("entry = %+v, want %+v", got, test.want)
			}
		})
	}
	t.Run("metadata error keeps nothing", func(t *testing.T) {
		got := newLibraryReplayJSON(1, libraryReplay{path: "a.replay"},
			replayMetadata{name: pointer("My match")}, errors.New("bad match data"))
		if got.Status != "unreadable" || got.Error == nil || *got.Error != "bad match data" || got.Name != nil {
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
