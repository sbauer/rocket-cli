package video

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/sbauer/go-rocket/timeline"
)

// The test program is also the browser for most tests, which say what it does.
const actVariable = "ROCKET_TEST_ACT"

func TestMain(m *testing.M) {
	if act := os.Getenv(actVariable); act != "" {
		if err := actAsBrowser(act, os.Args[len(os.Args)-1]); err != nil {
			fmt.Fprintln(os.Stderr, err)
			os.Exit(1)
		}
		return
	}
	os.Exit(m.Run())
}

func actAsBrowser(act, url string) error {
	post := func(name, body string) error {
		response, err := http.Post(url+name, "", strings.NewReader(body))
		if err != nil {
			return err
		}
		return response.Body.Close()
	}
	response, err := http.Get(url)
	if err != nil {
		return err
	}
	page, err := io.ReadAll(response.Body)
	if err != nil || !bytes.Contains(page, []byte("Somebody")) {
		return fmt.Errorf("the page does not have the match (%w)", err)
	}
	if response, err = http.Get(url[:strings.LastIndex(strings.TrimSuffix(url, "/"), "/")+1]); err != nil || response.StatusCode != http.StatusNotFound {
		return fmt.Errorf("the page has a second address (%w)", err)
	}
	switch act {
	case "closes":
		return nil
	case "hangs":
		time.Sleep(time.Minute)
	case "fails":
		return post("error", "cannot encode")
	}
	const total = "\x00\x00\x00\x03"
	steps := [][2]string{
		{"config?primaries=1&transfer=1&matrix=1&full=false", "config"},
		{"pictures", total + "\x00\x00\x00\x03\x01one" + "\x00\x00\x00\x03\x00two"},
		{"pictures", total + "\x00\x00\x00\x05\x00three"},
		{"done", ""},
	}
	switch act {
	case "loses a picture":
		steps[2][1] = total
	case "cuts a picture":
		steps[2][1] = steps[2][1][:10]
	case "repeats the configuration":
		steps = slices.Insert(steps, 2, steps[0])
	case "changes the configuration":
		steps = slices.Insert(steps, 2, [2]string{steps[0][0], "other"})
	case "changes the colors":
		steps = slices.Insert(steps, 2, [2]string{"config?primaries=9&transfer=1&matrix=9&full=false", steps[0][1]})
	}
	for _, step := range steps {
		if err := post(step[0], step[1]); err != nil {
			return err
		}
	}
	time.Sleep(time.Minute) // Browsers stay open.
	return nil
}

func match() *timeline.Timeline {
	return &timeline.Timeline{
		Version: timeline.Version, Map: "Stadium_P", Duration: 500, Players: []timeline.Player{{Name: "Somebody"}}, Score: []timeline.Score{{}}, Tracks: []timeline.Track{},
	}
}

func TestWrite(t *testing.T) {
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct{ act, err string }{
		{"works", ""},
		{"closes", "closed before the video was complete"},
		{"fails", "cannot encode"},
		{"loses a picture", "sent 2 of 3 pictures"},
		{"cuts a picture", "unexpected EOF"},
		{"repeats the configuration", ""},
		{"changes the configuration", "changed how it encodes"},
		{"changes the colors", "changed how it encodes"},
	} {
		t.Run(tt.act, func(t *testing.T) {
			t.Setenv(BrowserVariable, program)
			t.Setenv(actVariable, tt.act)
			temporary := t.TempDir()
			t.Setenv("TMPDIR", temporary)
			t.Setenv("TMP", temporary)
			var file bytes.Buffer
			var shares []float64
			err := Write(context.Background(), &file, match(), "low", func(share float64) { shares = append(shares, share) })
			if tt.err != "" {
				if err == nil || !strings.Contains(err.Error(), tt.err) || file.Len() != 0 {
					t.Errorf("got %v and %d bytes, want an error with %q", err, file.Len(), tt.err)
				}
			} else if err != nil {
				t.Error(err)
			} else {
				if got := strings.Join(pictures(t, file.Bytes()), " "); got != "one two three" {
					t.Errorf("got pictures %q", got)
				}
				if len(shares) != 2 || shares[1] != 1 {
					t.Errorf("got progress %v", shares)
				}
			}
			if left, err := os.ReadDir(temporary); err != nil || len(left) != 0 {
				t.Errorf("left files %v (%v)", left, err)
			}
		})
	}
}

func TestWriteCancelled(t *testing.T) {
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(BrowserVariable, program)
	t.Setenv(actVariable, "hangs")
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	start := time.Now()
	if err := Write(ctx, io.Discard, match(), "low", nil); !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > 10*time.Second {
		t.Errorf("got %v after %v", err, time.Since(start))
	}
}

// A slowDisk is still writing the start of the file when the video is cancelled.
type slowDisk struct {
	cancel context.CancelFunc
	writes int
	bytes.Buffer
}

func (d *slowDisk) Write(data []byte) (int, error) {
	d.cancel()
	d.writes++
	return d.Buffer.Write(data)
}

func TestWriteCancelledWhileCopying(t *testing.T) {
	program, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv(BrowserVariable, program)
	t.Setenv(actVariable, "works")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	disk := &slowDisk{cancel: cancel}
	if err := Write(ctx, disk, match(), "low", nil); !errors.Is(err, context.Canceled) {
		t.Errorf("got %v", err)
	}
	if disk.writes != 1 || bytes.Contains(disk.Bytes(), []byte("onetwo")) {
		t.Errorf("wrote %d times after it was cancelled", disk.writes-1)
	}
}

func TestWriteWithoutBrowser(t *testing.T) {
	t.Setenv(BrowserVariable, "missing-browser")
	if err := Write(context.Background(), io.Discard, match(), "low", nil); err == nil || !strings.Contains(err.Error(), BrowserVariable) {
		t.Errorf("got %v", err)
	}
	if err := Write(context.Background(), io.Discard, match(), "best", nil); err == nil || !strings.Contains(err.Error(), "best") {
		t.Errorf("got %v", err)
	}
}

// TestInstalledBrowser makes a video in a real browser.
func TestInstalledBrowser(t *testing.T) {
	if os.Getenv(BrowserVariable) == "" {
		t.Skipf("%s is not set", BrowserVariable)
	}
	for _, quality := range []string{"low", "high"} {
		var file bytes.Buffer
		if err := Write(context.Background(), &file, match(), quality, nil); err != nil {
			t.Fatal(err)
		}
		if got, want := len(pictures(t, file.Bytes())), formats[quality].Rate/2; got != want {
			t.Errorf("%s: got %d pictures, want %d", quality, got, want)
		}
		if config := find(t, file.Bytes(), "moov/trak/mdia/minf/stbl/stsd")[8+8+78:]; len(find(t, config, "avcC")) < 7 {
			t.Errorf("%s: got no decoder configuration", quality)
		}
	}
}
