package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// The test program is also the browser of one test.
const browserVariable = "ROCKET_TEST_BROWSER"

func TestMain(m *testing.M) {
	if os.Getenv(browserVariable) != "" {
		if err := sendVideo(os.Args[len(os.Args)-1]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		time.Sleep(time.Minute) // Browsers stay open.
		return
	}
	os.Exit(m.Run())
}

// sendVideo sends a picture that is larger than what fits in a pipe.
func sendVideo(url string) error {
	picture := make([]byte, 1<<20)
	header := []byte{0, 0, 0, 1, 0, 0x10, 0, 0, 1} // One picture of 1 MB, which is a key picture.
	for _, request := range []struct {
		name string
		body []byte
	}{{"config", []byte("config")}, {"pictures", append(header, picture...)}, {"done", nil}} {
		response, err := http.Post(url+request.name, "", bytes.NewReader(request.body))
		if err != nil {
			return err
		}
		response.Body.Close()
	}
	return nil
}

func TestCLIIntegration(t *testing.T) {
	dir := t.TempDir()
	name := "rocket"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	binary := filepath.Join(dir, name)
	if output, err := exec.Command("go", "build", "-mod=readonly", "-o", binary, ".").CombinedOutput(); err != nil {
		t.Fatalf("build CLI: %v\n%s", err, output)
	}
	fixture := filepath.Join("..", "..", "internal", "cli", "testdata", "territory.replay")
	original, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	run := func(t *testing.T, wantCode int, args ...string) (string, string) {
		t.Helper()
		var stdout, stderr bytes.Buffer
		cmd := exec.Command(binary, args...)
		cmd.Stdout, cmd.Stderr = &stdout, &stderr
		code := 0
		if err := cmd.Run(); err != nil {
			var exit *exec.ExitError
			if !errors.As(err, &exit) {
				t.Fatalf("execute CLI: %v", err)
			}
			code = exit.ExitCode()
		}
		if code != wantCode {
			t.Fatalf("args %v: exit %d, want %d\nstdout: %s\nstderr: %s",
				args, code, wantCode, &stdout, &stderr)
		}
		if code == 0 && stderr.Len() != 0 {
			t.Fatalf("successful command wrote stderr: %s", &stderr)
		}
		if code != 0 && (stdout.Len() != 0 || stderr.Len() == 0) {
			t.Fatalf("failed command streams: stdout %q, stderr %q", &stdout, &stderr)
		}
		return stdout.String(), stderr.String()
	}

	t.Run("help and errors", func(t *testing.T) {
		for _, command := range []string{"summary", "cast", "query", "frames", "trajectories"} {
			out, _ := run(t, 0, command, "--help")
			if !strings.Contains(out, "Usage: rocket "+command) {
				t.Fatalf("missing command help: %s", out)
			}
			run(t, 2, command)
		}
		run(t, 2, "unknown")
		missing := filepath.Join(dir, "missing.replay")
		_, errOut := run(t, 1, "summary", missing)
		if !strings.Contains(errOut, missing) {
			t.Fatalf("missing path not identified: %s", errOut)
		}
		run(t, 1, "summary", dir)
		malformed := filepath.Join(dir, "malformed.replay")
		if err := os.WriteFile(malformed, []byte{1, 2}, 0600); err != nil {
			t.Fatal(err)
		}
		run(t, 1, "summary", "--format", "json", malformed)
		run(t, 2, "summary", "--format", "xml", fixture)
	})

	t.Run("cast on stdout", func(t *testing.T) {
		if _, err := os.Stat("/dev/stdout"); err != nil {
			t.Skip(err)
		}
		// Shells redirect stdout to a pipe or to a file.
		file, err := os.Create(filepath.Join(t.TempDir(), "match.html"))
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		var pipe bytes.Buffer
		for _, stdout := range []io.Writer{&pipe, file} {
			var stderr bytes.Buffer
			cmd := exec.Command(binary, "cast", "-o", "/dev/stdout", fixture)
			cmd.Stdout, cmd.Stderr = stdout, &stderr
			if err := cmd.Run(); err != nil || stderr.String() != "Wrote /dev/stdout\n" {
				t.Fatalf("cast to %T: %v: %s", stdout, err, &stderr)
			}
		}
		content, err := os.ReadFile(file.Name())
		if err != nil {
			t.Fatal(err)
		}
		for _, page := range []string{pipe.String(), string(content)} {
			page = strings.TrimSpace(page)
			if !strings.HasPrefix(page, "<!DOCTYPE html>") || !strings.HasSuffix(page, "</html>") {
				t.Errorf("got more or less than the page: %.40q", page)
			}
		}
	})

	t.Run("stopping a video", func(t *testing.T) {
		if runtime.GOOS == "windows" {
			t.Skip("needs signals and a shell")
		}
		for _, tt := range []struct {
			name, before string
			signals      []os.Signal
		}{
			{"interrupt", "", []os.Signal{os.Interrupt}},
			{"terminate", "", []os.Signal{syscall.SIGTERM}},
			{"hang up", "", []os.Signal{syscall.SIGHUP}},
			{"hang up is ignored", "trap '' HUP; ", []os.Signal{syscall.SIGHUP, syscall.SIGTERM}},
		} {
			t.Run(tt.name, func(t *testing.T) {
				tools, output, temporary := t.TempDir(), t.TempDir(), t.TempDir()
				browser, started := filepath.Join(tools, "browser"), filepath.Join(tools, "started")
				if err := os.WriteFile(browser, []byte("#!/bin/sh\necho $$ > '"+started+".new'\nmv '"+started+".new' '"+started+"'\nexec sleep 60\n"), 0o700); err != nil {
					t.Fatal(err)
				}
				video := filepath.Join(output, "match.mp4")
				if err := os.WriteFile(video, []byte("old"), 0o600); err != nil {
					t.Fatal(err)
				}
				var stderr bytes.Buffer
				cmd := exec.Command("/bin/sh", "-c", tt.before+`exec "$0" "$@"`, binary, "cast", "--format", "mp4", "-o", video, fixture)
				cmd.Env = append(os.Environ(), "ROCKET_BROWSER="+browser, "TMPDIR="+temporary)
				cmd.Stderr = &stderr
				if err := cmd.Start(); err != nil {
					t.Fatal(err)
				}
				exited := make(chan struct{})
				go func() {
					cmd.Wait()
					close(exited)
				}()
				defer cmd.Process.Kill()
				var id []byte
				for deadline := time.Now().Add(20 * time.Second); len(id) == 0; time.Sleep(10 * time.Millisecond) {
					if id, _ = os.ReadFile(started); time.Now().After(deadline) {
						t.Fatal("the browser did not start")
					}
				}
				for i, signal := range tt.signals {
					if i > 0 {
						select {
						case <-exited:
							t.Fatalf("stopped by %v: %s", tt.signals[i-1], &stderr)
						case <-time.After(300 * time.Millisecond):
						}
					}
					if err := cmd.Process.Signal(signal); err != nil {
						t.Fatal(err)
					}
				}
				select {
				case <-exited:
				case <-time.After(20 * time.Second):
					t.Fatal("did not stop")
				}
				if code := cmd.ProcessState.ExitCode(); code != 1 || !strings.Contains(stderr.String(), "interrupted") {
					t.Errorf("exit %d: %s", code, &stderr)
				}
				pid, err := strconv.Atoi(strings.TrimSpace(string(id)))
				if err != nil {
					t.Fatal(err)
				}
				if process, err := os.FindProcess(pid); err == nil && process.Signal(syscall.Signal(0)) == nil {
					process.Kill()
					t.Error("the browser still runs")
				}
				if left, err := os.ReadDir(temporary); err != nil || len(left) != 0 {
					t.Errorf("left temporary files %v (%v)", left, err)
				}
				if left, err := os.ReadDir(output); err != nil || len(left) != 1 {
					t.Errorf("left files next to the video %v (%v)", left, err)
				}
				if content, err := os.ReadFile(video); err != nil || string(content) != "old" {
					t.Errorf("changed the existing file: %q (%v)", content, err)
				}
			})
		}
	})

	t.Run("video for a pipe that is not read", func(t *testing.T) {
		if _, err := os.Stat("/dev/stdout"); err != nil {
			t.Skip(err)
		}
		browser, err := os.Executable()
		if err != nil {
			t.Fatal(err)
		}
		for _, tt := range []struct {
			name, message string
			stop          func(*os.Process, *os.File) error
		}{
			{"closed", "broken pipe", func(_ *os.Process, reader *os.File) error { return reader.Close() }},
			{"full", "interrupted", func(process *os.Process, _ *os.File) error {
				time.Sleep(200 * time.Millisecond) // Until it is full.
				return process.Signal(syscall.SIGTERM)
			}},
		} {
			t.Run(tt.name, func(t *testing.T) {
				reader, writer, err := os.Pipe()
				if err != nil {
					t.Fatal(err)
				}
				defer reader.Close()
				temporary := t.TempDir()
				var stderr bytes.Buffer
				cmd := exec.Command(binary, "cast", "--format", "mp4", "-o", "/dev/stdout", fixture)
				cmd.Env = append(os.Environ(), "ROCKET_BROWSER="+browser, browserVariable+"=1", "TMPDIR="+temporary)
				cmd.Stdout, cmd.Stderr = writer, &stderr
				err = cmd.Start()
				writer.Close()
				if err != nil {
					t.Fatal(err)
				}
				defer time.AfterFunc(20*time.Second, func() { cmd.Process.Kill() }).Stop()
				start := make([]byte, 8)
				if _, err := io.ReadFull(reader, start); err != nil || string(start[4:]) != "ftyp" {
					t.Errorf("got %q (%v)", start, err)
				}
				if err := tt.stop(cmd.Process, reader); err != nil {
					t.Error(err)
				}
				cmd.Wait() // The reader of a full pipe is still open.
				if code := cmd.ProcessState.ExitCode(); code != 1 || !strings.Contains(stderr.String(), tt.message) {
					t.Errorf("exit %d: %s", code, &stderr)
				}
				if left, err := os.ReadDir(temporary); err != nil || len(left) != 0 {
					t.Errorf("left temporary files %v (%v)", left, err)
				}
			})
		}
	})

	t.Run("cast onto the replay", func(t *testing.T) {
		if _, err := os.Stat("/dev/fd"); err != nil {
			t.Skip(err)
		}
		// Descriptor 3 and stdout append to the replay, as with >>, and stdin reads it.
		for _, tt := range []struct{ output, input string }{
			{"/dev/stdout", "match.replay"}, {"/dev/fd/3", "match.replay"},
			{"match.replay", "/dev/stdin"}, {"/dev/stdout", "/dev/stdin"},
		} {
			dir := t.TempDir()
			replay := filepath.Join(dir, "match.replay")
			if err := os.WriteFile(replay, original, 0o600); err != nil {
				t.Fatal(err)
			}
			reader, err := os.Open(replay)
			if err != nil {
				t.Fatal(err)
			}
			writer, err := os.OpenFile(replay, os.O_WRONLY|os.O_APPEND, 0)
			if err != nil {
				t.Fatal(err)
			}
			var stderr bytes.Buffer
			cmd := exec.Command(binary, "cast", "-o", tt.output, tt.input)
			cmd.Dir, cmd.Stdin, cmd.Stdout, cmd.Stderr, cmd.ExtraFiles = dir, reader, writer, &stderr, []*os.File{writer}
			err = cmd.Run()
			reader.Close()
			writer.Close()
			if err == nil || !strings.Contains(stderr.String(), "overwrite the replay") {
				t.Errorf("cast %s to %s: %v: %s", tt.input, tt.output, err, &stderr)
			}
			if after, err := os.ReadFile(replay); err != nil || !bytes.Equal(after, original) {
				t.Errorf("cast %s to %s changed the replay (%v)", tt.input, tt.output, err)
			}
		}
	})

	t.Run("match summary", func(t *testing.T) {
		out, _ := run(t, 0, "summary", fixture)
		for _, want := range []string{"Map: UF_Day_P", "Match type: Private",
			"Blue score: unknown", "Players:", "Drogings", "76561198052527453", "No goals recorded."} {
			if !strings.Contains(out, want) {
				t.Errorf("summary missing %q:\n%s", want, out)
			}
		}
	})

	t.Run("JSON summary", func(t *testing.T) {
		out, _ := run(t, 0, "summary", "--format", "json", fixture)
		var result struct {
			Metadata struct {
				ClassName string `json:"class_name"`
			} `json:"metadata"`
			Match struct {
				Map      string `json:"map"`
				TeamSize *int   `json:"team_size"`
				Players  []struct {
					Name     string `json:"name"`
					OnlineID string `json:"online_id"`
				} `json:"players"`
				Goals []any `json:"goals"`
			} `json:"match"`
		}
		if err := json.Unmarshal([]byte(out), &result); err != nil {
			t.Fatal(err)
		}
		if result.Metadata.ClassName != "TAGame.Replay_Soccar_TA" || result.Match.Map != "UF_Day_P" ||
			result.Match.TeamSize != nil || len(result.Match.Players) != 1 ||
			result.Match.Players[0].OnlineID != "76561198052527453" || result.Match.Goals == nil {
			t.Fatalf("unexpected JSON summary: %+v", result)
		}
	})

	t.Run("replay library", func(t *testing.T) {
		library := t.TempDir()
		path := filepath.Join(library, "library-match.replay")
		if err := os.WriteFile(path, original, 0600); err != nil {
			t.Fatal(err)
		}
		t.Setenv("ROCKET_REPLAY_DIR", library)
		out, _ := run(t, 0, "replays", "list")
		if !strings.Contains(out, "library-match.replay") || !strings.Contains(out, "UF_Day_P") {
			t.Fatalf("missing library entry: %s", out)
		}
		for _, selector := range []string{"latest", "1", "library-match", "library-match.replay"} {
			out, _ := run(t, 0, "summary", "--format", "json", "--dir", library, selector)
			if !json.Valid([]byte(out)) || !strings.Contains(out, "UF_Day_P") {
				t.Fatalf("invalid selected summary: %s", out)
			}
		}
		run(t, 1, "summary", "--dir", library, "2")
		after, err := os.ReadFile(path)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(after, original) {
			t.Fatal("library command modified replay")
		}
	})

	t.Run("network exports", func(t *testing.T) {
		out, _ := run(t, 0, "frames", fixture)
		var frames struct {
			Frames []struct {
				Index  int `json:"index"`
				Actors []struct {
					ActorID int32 `json:"actor_id"`
				} `json:"actors"`
			} `json:"frames"`
		}
		if err := json.Unmarshal([]byte(out), &frames); err != nil {
			t.Fatal(err)
		}
		if len(frames.Frames) != 248 || frames.Frames[0].Index != 0 || len(frames.Frames[0].Actors) == 0 {
			t.Fatalf("unexpected decoded frames: %d", len(frames.Frames))
		}
		out, _ = run(t, 0, "trajectories", fixture)
		var trajectories struct {
			Trajectories []struct {
				Kind    string `json:"kind"`
				Samples []any  `json:"samples"`
			} `json:"trajectories"`
		}
		if err := json.Unmarshal([]byte(out), &trajectories); err != nil {
			t.Fatal(err)
		}
		kinds := map[string]int{}
		for _, trajectory := range trajectories.Trajectories {
			kinds[trajectory.Kind] += len(trajectory.Samples)
		}
		if kinds["car"] == 0 || kinds["ball"] == 0 {
			t.Fatalf("missing position samples: %v", kinds)
		}
	})

	t.Run("query", func(t *testing.T) {
		out, _ := run(t, 0, "query", "--format", "json", "--sql",
			"SELECT name AS value, online_id AS value FROM players", fixture)
		var result struct {
			SchemaVersion int        `json:"schema_version"`
			Columns       []string   `json:"columns"`
			Rows          [][]string `json:"rows"`
		}
		if err := json.Unmarshal([]byte(out), &result); err != nil {
			t.Fatal(err)
		}
		if result.SchemaVersion != 1 || len(result.Columns) != 2 || result.Columns[0] != "value" ||
			result.Columns[1] != "value" || len(result.Rows) != 1 ||
			result.Rows[0][0] != "Drogings" || result.Rows[0][1] != "76561198052527453" {
			t.Fatalf("unexpected query result: %+v", result)
		}
		_, errOut := run(t, 1, "query", "--sql", "SELECT count(*) FROM positions", fixture)
		if !strings.Contains(errOut, "--decode-network") {
			t.Fatalf("missing position diagnostic: %s", errOut)
		}
		out, _ = run(t, 0, "query", "--decode-network", "--format", "csv",
			"--sql", "SELECT kind, count(*) FROM positions GROUP BY kind ORDER BY kind", fixture)
		if !strings.Contains(out, "ball,") || !strings.Contains(out, "car,") {
			t.Fatalf("missing decoded positions: %s", out)
		}
		run(t, 1, "query", "--sql", "PRAGMA query_only=OFF", fixture)
		run(t, 1, "query", "--sql", "SELECT 1; DROP TABLE players", fixture)
	})

	t.Run("CRC modes", func(t *testing.T) {
		corrupt := bytes.Clone(original)
		corrupt[4] ^= 1
		path := filepath.Join(dir, "bad-crc.replay")
		if err := os.WriteFile(path, corrupt, 0600); err != nil {
			t.Fatal(err)
		}
		_, errOut := run(t, 1, "summary", "--format", "json", path)
		if !strings.Contains(errOut, "CRC") {
			t.Fatalf("missing CRC diagnostic: %s", errOut)
		}
		run(t, 0, "summary", "--crc", "never", path)
		run(t, 0, "summary", "--crc", "on-error", path)
	})

	after, err := os.ReadFile(fixture)
	if err != nil {
		t.Fatal(err)
	}
	if sha256.Sum256(after) != sha256.Sum256(original) {
		t.Fatal("CLI modified the replay fixture")
	}
}
