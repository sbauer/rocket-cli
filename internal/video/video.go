// Package video writes a timeline as an MP4 video. An installed browser draws
// and encodes the pictures, without a window, and this package makes the file.
package video

import (
	"bufio"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"sync"
	"time"

	"github.com/sbauer/go-rocket/timeline"

	"github.com/sbauer/rocket-cli/internal/page"
)

// Qualities are the names of the qualities, from low to high.
var Qualities = []string{"low", "medium", "high", "ultra"}

var formats = map[string]page.Video{
	"low":    {Width: 1280, Height: 720, Rate: 30, Bitrate: 3_000_000, Codec: "avc1.64001f", Scene: "high"},
	"medium": {Width: 1920, Height: 1080, Rate: 30, Bitrate: 6_000_000, Codec: "avc1.640028", Scene: "high"},
	"high":   {Width: 1920, Height: 1080, Rate: 60, Bitrate: 10_000_000, Codec: "avc1.64002a", Scene: "high"},
	"ultra":  {Width: 3840, Height: 2160, Rate: 60, Bitrate: 35_000_000, Codec: "avc1.640034", Scene: "high"},
}

const (
	maxStall = time.Minute // How long the browser may take for the next pictures.
	maxBatch = 64 << 20
)

// Write writes a video of a whole match. It calls progress, if there is one,
// with the share that is done.
func Write(ctx context.Context, w io.Writer, match *timeline.Timeline, quality string, progress func(float64)) error {
	format, ok := formats[quality]
	if !ok {
		return fmt.Errorf("unknown quality %q", quality)
	}
	browsers, err := findBrowsers()
	if err != nil {
		return err
	}
	var failed []error
	for _, browser := range browsers {
		r := &recording{format: format, progress: progress, updates: make(chan struct{}, 1), finished: make(chan error, 1)}
		err := r.record(ctx, w, browser, match)
		if err == nil || ctx.Err() != nil || r.pictures() > 0 {
			return err
		}
		// Not every browser can encode videos, so another one may still work.
		failed = append(failed, fmt.Errorf("%s: %w", filepath.Base(browser), err))
	}
	return errors.Join(failed...)
}

// A recording receives the pictures from one browser.
type recording struct {
	format   page.Video
	progress func(float64)
	lock     sync.Mutex // For the track and media, which requests change.
	track    track
	total    int // How many pictures the video will have.
	media    *os.File
	updates  chan struct{}
	finished chan error
}

func (r *recording) record(ctx context.Context, w io.Writer, browser string, match *timeline.Timeline) (err error) {
	directory, err := os.MkdirTemp("", "rocket-video-")
	if err != nil {
		return err
	}
	defer removeDirectory(directory)
	if r.media, err = os.Create(filepath.Join(directory, "media")); err != nil {
		return err
	}
	defer r.media.Close()
	profile := filepath.Join(directory, "profile")
	if err := os.Mkdir(profile, 0o700); err != nil {
		return err
	}

	var html bytes.Buffer
	if err := page.WriteVideo(&html, match, r.format); err != nil {
		return err
	}
	// Other programs and web pages cannot guess the address.
	secret := make([]byte, 16)
	if _, err := rand.Read(secret); err != nil {
		return err
	}
	path := "/" + hex.EncodeToString(secret) + "/"
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return err
	}
	server := &http.Server{Handler: r.handler(path, html.Bytes()), ReadHeaderTimeout: 10 * time.Second}
	go server.Serve(listener)
	defer server.Close()

	browserCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	cmd, err := openPage(browserCtx, browser, profile, "http://"+listener.Addr().String()+path)
	if err != nil {
		return err
	}
	exited := make(chan error, 1)
	go func() { exited <- cmd.Wait() }()
	err = r.wait(ctx, exited)
	cancel() // This closes the browser.
	server.Close()
	select {
	case <-exited:
	case <-time.After(5 * time.Second):
	}
	if err != nil {
		return err
	}
	r.lock.Lock()
	defer r.lock.Unlock()
	if _, err := r.media.Seek(0, io.SeekStart); err != nil {
		return err
	}
	r.track.width, r.track.height, r.track.rate = r.format.Width, r.format.Height, r.format.Rate
	return writeMP4(cancelWriter{ctx, w}, &r.track, bufio.NewReaderSize(r.media, 1<<20))
}

// A cancelWriter fails once its context is done. A video can have gigabytes, and
// is copied in small parts.
type cancelWriter struct {
	ctx context.Context
	w   io.Writer
}

func (c cancelWriter) Write(data []byte) (int, error) {
	if err := c.ctx.Err(); err != nil {
		return 0, err
	}
	return c.w.Write(data)
}

// wait returns when the browser has sent the whole video, or failed to.
func (r *recording) wait(ctx context.Context, exited chan error) error {
	stalled := time.NewTimer(maxStall)
	defer stalled.Stop()
	for {
		select {
		case err := <-r.finished:
			return err
		case <-r.updates:
			stalled.Reset(maxStall)
		case <-ctx.Done():
			return ctx.Err()
		case err := <-exited:
			exited <- err
			select {
			case err := <-r.finished:
				return err
			default:
			}
			return errors.New("the browser closed before the video was complete")
		case <-stalled.C:
			return fmt.Errorf("the browser sent nothing for %v", maxStall)
		}
	}
}

func (r *recording) handler(path string, html []byte) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+path+"{$}", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Write(html)
		r.update()
	})
	// The page sends one request after the other.
	handle := func(name string, receive func(*http.Request, []byte) error) {
		mux.HandleFunc("POST "+path+name, func(w http.ResponseWriter, request *http.Request) {
			body, err := io.ReadAll(http.MaxBytesReader(w, request.Body, maxBatch))
			if err == nil {
				r.lock.Lock()
				err = receive(request, body)
				r.lock.Unlock()
			}
			if err != nil {
				r.finish(err)
				http.Error(w, "", http.StatusBadRequest)
				return
			}
			w.WriteHeader(http.StatusNoContent)
			r.update()
		})
	}
	handle("config", func(request *http.Request, body []byte) error {
		// The file has one configuration for all pictures. Browsers can send it again.
		color := parseColor(request)
		if r.track.config != nil && !(bytes.Equal(r.track.config, body) && reflect.DeepEqual(r.track.color, color)) {
			return errors.New("the browser changed how it encodes the pictures during the video")
		}
		r.track.config, r.track.color = body, color
		return nil
	})
	handle("pictures", func(_ *http.Request, body []byte) error { return r.receive(body) })
	handle("done", func(*http.Request, []byte) error {
		var err error
		if got := len(r.track.samples); got != r.total {
			err = fmt.Errorf("the browser sent %d of %d pictures", got, r.total)
		}
		r.finish(err)
		return nil
	})
	handle("error", func(_ *http.Request, body []byte) error { return errors.New(string(body)) })
	return mux
}

func (r *recording) pictures() int {
	r.lock.Lock()
	defer r.lock.Unlock()
	return len(r.track.samples)
}

// receive stores pictures, which each start with their size and whether they
// are a key picture. The first bytes say how many pictures the video will have.
func (r *recording) receive(body []byte) error {
	if len(body) < 4 {
		return io.ErrUnexpectedEOF
	}
	r.total = int(binary.BigEndian.Uint32(body))
	for body = body[4:]; len(body) > 0; {
		if len(body) < 5 {
			return io.ErrUnexpectedEOF
		}
		size, key := binary.BigEndian.Uint32(body), body[4] != 0
		body = body[5:]
		if uint64(size) > uint64(len(body)) {
			return io.ErrUnexpectedEOF
		}
		if _, err := r.media.Write(body[:size]); err != nil {
			return err
		}
		body = body[size:]
		r.track.samples = append(r.track.samples, sample{size, key})
	}
	if r.progress != nil && r.total > 0 {
		r.progress(min(1, float64(len(r.track.samples))/float64(r.total)))
	}
	return nil
}

func (r *recording) update() {
	select {
	case r.updates <- struct{}{}:
	default:
	}
}

func (r *recording) finish(err error) {
	select {
	case r.finished <- err:
	default:
	}
}

// parseColor returns nil if the browser did not say how it encodes colors.
func parseColor(request *http.Request) *color {
	var values [3]uint16
	for i, name := range []string{"primaries", "transfer", "matrix"} {
		value, err := strconv.ParseUint(request.FormValue(name), 10, 16)
		if err != nil {
			return nil
		}
		values[i] = uint16(value)
	}
	return &color{values[0], values[1], values[2], request.FormValue("full") == "true"}
}

// removeDirectory tries again for a while, because the last processes of a
// browser can still be using its profile.
func removeDirectory(name string) {
	for i := 0; i < 20 && os.RemoveAll(name) != nil; i++ {
		time.Sleep(100 * time.Millisecond)
	}
}
