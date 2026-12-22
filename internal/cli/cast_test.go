package cli

import (
	"bytes"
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
		{"no arguments", nil, 2, "", "exactly one"},
		{"two replays", []string{"match.replay", "match.replay"}, 2, "", "exactly one"},
		{"invalid crc", []string{"--crc", "sometimes", "match.replay"}, 2, "", "invalid --crc"},
		{"invalid format", []string{"--format", "avi", "match.replay"}, 2, "", "invalid --format"},
		{"invalid quality", []string{"--format", "mp4", "--quality", "best", "match.replay"}, 2, "", "invalid --quality"},
		{"quality of a page", []string{"--quality", "high", "match.replay"}, 2, "", "add --format mp4"},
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
				page, err := os.ReadFile(filepath.Clean(tt.output))
				if err != nil || !bytes.Contains(page, []byte("Drogings")) || !bytes.Contains(page, []byte("<title>match")) {
					t.Errorf("the page does not show the match (%v)", err)
				}
			}
		})
	}
}
