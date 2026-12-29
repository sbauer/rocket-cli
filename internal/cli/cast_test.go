package cli

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCast(t *testing.T) {
	fixture, err := os.ReadFile("testdata/territory.replay")
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name   string
		args   []string
		code   int
		output string // The only new file, if any.
		text   string // On stderr.
	}{
		{"default name", []string{"match.replay"}, 0, "match.html", "Wrote match.html\n"},
		{"chosen name", []string{"-o", "final.html", "match.replay"}, 0, "final.html", "Wrote final.html\n"},
		{"selector", []string{"--dir", ".", "latest"}, 0, "match.html", "Wrote match.html\n"},
		{"timeline", []string{"--format", "json", "match.replay"}, 0, "match.json", "Wrote match.json\n"},
		{"file named -", []string{"-o", "./-", "match.replay"}, 0, "-", "Wrote ./-\n"},
		{"no arguments", nil, 2, "", "exactly one"},
		{"two replays", []string{"match.replay", "match.replay"}, 2, "", "exactly one"},
		{"invalid crc", []string{"--crc", "sometimes", "match.replay"}, 2, "", "invalid --crc"},
		{"invalid format", []string{"--format", "avi", "match.replay"}, 2, "", "invalid --format"},
		{"invalid quality", []string{"--format", "mp4", "--quality", "best", "match.replay"}, 2, "", "invalid --quality"},
		{"quality of a page", []string{"--quality", "high", "match.replay"}, 2, "", "add --format mp4"},
		{"quality of a timeline", []string{"--format", "json", "--quality", "high", "match.replay"}, 2, "", "add --format mp4"},
		{"no browser", []string{"--format", "mp4", "match.replay"}, 1, "", "ROCKET_BROWSER"},
		{"missing replay", []string{"./missing.replay"}, 1, "", "missing.replay"},
		{"not a replay", []string{"match.txt"}, 1, "", "match.txt"},
		{"missing directory", []string{"-o", "missing/match.html", "match.replay"}, 1, "", `write "missing/match.html"`},
		{"same file", []string{"-o", "match.replay", "match.replay"}, 1, "", `overwrite the replay "match.replay"`},
		{
			// Some systems reject this name for the same file because of its length.
			"same file by a long name", []string{"-o", strings.Repeat("./", 2500) + "match.replay", "match.replay"}, 1, "", "match.replay",
		},
	} {
		t.Run(tt.name, func(t *testing.T) {
			t.Chdir(t.TempDir())
			t.Setenv("ROCKET_BROWSER", "missing-browser")
			for name, content := range map[string][]byte{"match.replay": fixture, "match.txt": []byte("not a replay")} {
				if err := os.WriteFile(name, content, 0600); err != nil {
					t.Fatal(err)
				}
			}
			var out, errOut bytes.Buffer
			if code := Run(append([]string{"cast"}, tt.args...), &out, &errOut); code != tt.code {
				t.Fatalf("exit = %d, want %d; stderr: %s", code, tt.code, &errOut)
			}
			if out.Len() != 0 || !strings.Contains(errOut.String(), tt.text) {
				t.Errorf("stdout: %q; stderr: %q, want %q", &out, &errOut, tt.text)
			}
			var created []string
			entries, err := os.ReadDir(".")
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range entries {
				if name := entry.Name(); name != "match.replay" && name != "match.txt" {
					created = append(created, name)
				}
			}
			if got := strings.Join(created, " "); got != tt.output {
				t.Errorf("created %q, want %q", got, tt.output)
			}
			if content, err := os.ReadFile("match.replay"); err != nil || !bytes.Equal(content, fixture) {
				t.Error("the replay changed")
			}
			if tt.output != "" {
				written, err := os.ReadFile(filepath.Clean(tt.output))
				shown := bytes.Contains(written, []byte("Drogings"))
				if filepath.Ext(tt.output) == ".json" {
					shown = shown && json.Valid(written)
				} else {
					shown = shown && bytes.Contains(written, []byte("<title>match"))
				}
				if err != nil || !shown {
					t.Errorf("%s does not have the match (%v)", tt.output, err)
				}
			}
		})
	}
}

// The JSON is the timeline that the page plays, so that the two always agree.
func TestCastTimelineIsThePagesTimeline(t *testing.T) {
	fixture, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	if err := os.WriteFile("match.replay", fixture, 0600); err != nil {
		t.Fatal(err)
	}
	for _, format := range []string{"html", "json"} {
		var out, errOut bytes.Buffer
		if code := Run([]string{"cast", "--format", format, "match.replay"}, &out, &errOut); code != 0 {
			t.Fatalf("%s: exit = %d; stderr: %s", format, code, &errOut)
		}
	}
	page, err := os.ReadFile("match.html")
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile("match.json")
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.HasSuffix(data, []byte("}\n")) || bytes.Count(data, []byte("\n")) != 1 {
		t.Errorf("the timeline is not one line of JSON")
	}
	embedded := `<script id="timeline" type="application/json">` + strings.TrimSuffix(string(data), "\n") + `</script>`
	if !strings.Contains(string(page), embedded) {
		t.Error("the page plays another timeline")
	}
	var timeline struct {
		Version int `json:"version"`
		Tracks  []struct {
			Kind string `json:"kind"`
		} `json:"tracks"`
	}
	if err := json.Unmarshal(data, &timeline); err != nil || timeline.Version != 1 || len(timeline.Tracks) == 0 {
		t.Errorf("timeline version %d with %d tracks (%v)", timeline.Version, len(timeline.Tracks), err)
	}
}

func TestCastToStdout(t *testing.T) {
	fixture, err := os.ReadFile(fixturePath)
	if err != nil {
		t.Fatal(err)
	}
	t.Chdir(t.TempDir())
	t.Setenv("ROCKET_BROWSER", "missing-browser")
	if err := os.WriteFile("match.replay", fixture, 0600); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		format string
		code   int
		want   string // At the start of stdout.
		text   string // On stderr.
	}{
		{"html", 0, "<!DOCTYPE html>", ""},
		{"json", 0, `{"version":1,`, ""},
		{"mp4", 1, "", "ROCKET_BROWSER"},
	} {
		t.Run(tt.format, func(t *testing.T) {
			var out, errOut bytes.Buffer
			if code := Run([]string{"cast", "--format", tt.format, "-o", "-", "match.replay"}, &out, &errOut); code != tt.code {
				t.Fatalf("exit = %d, want %d; stderr: %s", code, tt.code, &errOut)
			}
			if !strings.HasPrefix(out.String(), tt.want) || (tt.want == "") != (out.Len() == 0) {
				t.Errorf("stdout starts with %.40q, want %q", &out, tt.want)
			}
			if !strings.Contains(errOut.String(), tt.text) || (tt.text == "") != (errOut.Len() == 0) {
				t.Errorf("stderr: %q, want %q", &errOut, tt.text)
			}
			entries, err := os.ReadDir(".")
			if err != nil || len(entries) != 1 {
				t.Errorf("wrote a file (%d entries, %v)", len(entries), err)
			}
		})
	}
	// Stdout can lead to the replay, which stays as it is.
	replay, err := os.OpenFile("match.replay", os.O_WRONLY|os.O_APPEND, 0)
	if err != nil {
		t.Fatal(err)
	}
	defer replay.Close()
	var errOut bytes.Buffer
	if code := Run([]string{"cast", "--format", "json", "-o", "-", "match.replay"}, replay, &errOut); code != 1 ||
		!strings.Contains(errOut.String(), "overwrite the replay") {
		t.Errorf("exit = %d; stderr: %q", code, &errOut)
	}
	if content, err := os.ReadFile("match.replay"); err != nil || !bytes.Equal(content, fixture) {
		t.Error("the replay changed")
	}
	// Nothing is written unless the whole output can be made.
	var out bytes.Buffer
	errOut.Reset()
	if code := Run([]string{"cast", "--format", "json", "-o", "-", "missing.replay"}, &out, &errOut); code != 1 || out.Len() != 0 {
		t.Errorf("exit = %d with %d bytes on stdout", code, out.Len())
	}
}
