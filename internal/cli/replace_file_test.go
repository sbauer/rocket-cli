package cli

import (
	"errors"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestFollowLinks(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "build", "exports"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "match.html"), []byte("unrelated"), 0o644); err != nil {
		t.Fatal(err)
	}
	for name, target := range map[string]string{
		"exports": "build/exports", "latest.html": "exports/../match.html", "chain.html": "latest.html",
		"absolute.html": filepath.Join(root, "build", "new.html"), "existing.html": "match.html",
		"loop.html": "loop.html", "lost.html": "missing/match.html",
	} {
		if err := os.Symlink(target, filepath.Join(root, name)); err != nil {
			t.Skip(err)
		}
	}
	for _, tt := range []struct{ name, want string }{
		{"new.html", "new.html"},
		{"match.html", "match.html"},
		{"existing.html", "match.html"},
		{"latest.html", "build/match.html"},
		{"chain.html", "build/match.html"},
		{"absolute.html", "build/new.html"},
		{"exports/../new.html", "build/new.html"},
		{"loop.html", ""},
		{"lost.html", ""},
		{"missing/new.html", ""},
	} {
		got, err := followLinks(root + "/" + tt.name)
		if tt.want == "" {
			if err == nil {
				t.Errorf("%s leads to %s, want an error", tt.name, got)
			}
		} else if want := filepath.Join(root, tt.want); err != nil || got != want {
			t.Errorf("%s leads to %s (%v), want %s", tt.name, got, err, want)
		}
	}

	input, err := os.Stat("testdata")
	if err != nil {
		t.Fatal(err)
	}
	if err := replaceFile(filepath.Join(root, "latest.html"), input, func(w io.Writer) error {
		_, err := io.WriteString(w, "page")
		return err
	}); err != nil {
		t.Fatal(err)
	}
	for name, want := range map[string]string{"match.html": "unrelated", "build/match.html": "page"} {
		if content, err := os.ReadFile(filepath.Join(root, name)); string(content) != want {
			t.Errorf("%s contains %q (%v), want %q", name, content, err, want)
		}
	}
}

func TestReplaceFile(t *testing.T) {
	full := errors.New("disk full")
	input, err := os.Stat("testdata")
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name     string
		previous string
		mode     os.FileMode
		link     bool
		err      error
		want     string
	}{
		{name: "new page", want: "new page"},
		{name: "new page fails", err: full},
		{name: "existing page", previous: "old page", mode: 0o600, want: "new page"},
		{name: "existing page fails", previous: "old page", mode: 0o644, err: full, want: "old page"},
		{name: "link to a missing page", link: true, want: "new page"},
		{name: "link to a missing page fails", link: true, err: full},
		{name: "link", previous: "old page", mode: 0o644, link: true, want: "new page"},
		{name: "link fails", previous: "old page", mode: 0o644, link: true, err: full, want: "old page"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			directory := t.TempDir()
			name := filepath.Join(directory, "match.html")
			output := name
			if tt.previous != "" {
				if err := os.WriteFile(name, []byte(tt.previous), tt.mode); err != nil {
					t.Fatal(err)
				}
			}
			if tt.link {
				links := t.TempDir()
				output = filepath.Join(links, "link.html")
				target, err := filepath.EvalSymlinks(directory)
				if err != nil {
					t.Fatal(err)
				}
				if links, err = filepath.EvalSymlinks(links); err != nil {
					t.Fatal(err)
				}
				if target, err = filepath.Rel(links, target); err != nil {
					t.Fatal(err)
				}
				if err := os.Symlink(filepath.Join(target, "match.html"), output); err != nil {
					t.Skip(err)
				}
			}

			err := replaceFile(output, input, func(w io.Writer) error {
				if _, err := io.WriteString(w, "new "); err != nil || tt.err != nil {
					return errors.Join(err, tt.err)
				}
				_, err := io.WriteString(w, "page")
				return err
			})
			if !errors.Is(err, tt.err) {
				t.Errorf("got error %v, want %v", err, tt.err)
			}
			content, err := os.ReadFile(name)
			if string(content) != tt.want || err != nil && tt.want != "" {
				t.Errorf("got page %q (%v), want %q", content, err, tt.want)
			}
			if info, err := os.Stat(name); err == nil && tt.mode != 0 && runtime.GOOS != "windows" && info.Mode() != tt.mode {
				t.Errorf("got mode %v, want %v", info.Mode(), tt.mode)
			}
			if tt.link {
				if _, err := os.Readlink(output); err != nil {
					t.Errorf("the link was replaced: %v", err)
				}
			}
			entries, err := os.ReadDir(directory)
			if err != nil {
				t.Fatal(err)
			}
			for _, entry := range entries {
				if entry.Name() != "match.html" {
					t.Errorf("left %s behind", entry.Name())
				}
			}
		})
	}
}
