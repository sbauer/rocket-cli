package cli

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strings"
	"syscall"

	"github.com/sbauer/go-rocket/parsers"
	"github.com/sbauer/go-rocket/timeline"

	"github.com/sbauer/rocket-cli/internal/page"
	"github.com/sbauer/rocket-cli/internal/video"
)

func cast(args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("cast", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	crc := flags.String("crc", "always", "CRC validation: always, never, or on-error")
	dir := flags.String("dir", "", "Replay library directory")
	output := flags.String("o", "", "File to write")
	format := flags.String("format", "html", "Output format: html, mp4, or json")
	quality := flags.String("quality", "", "Quality of a video: low, medium, high, or ultra")
	if err := flags.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			_, err := io.WriteString(stdout, castHelp)
			return err
		}
		return &usageError{err}
	}
	if flags.NArg() != 1 {
		return &usageError{fmt.Errorf("cast requires exactly one replay file; use rocket cast --help")}
	}
	mode, err := crcMode(*crc)
	if err != nil {
		return &usageError{err}
	}
	switch {
	case *format != "html" && *format != "mp4" && *format != "json":
		return &usageError{fmt.Errorf("invalid --format %q; use html, mp4, or json", *format)}
	case *format != "mp4" && *quality != "":
		return &usageError{errors.New("--quality is for videos; add --format mp4")}
	case *quality == "":
		*quality = "high"
	case !slices.Contains(video.Qualities, *quality):
		return &usageError{fmt.Errorf("invalid --quality %q; use %s", *quality, strings.Join(video.Qualities, ", "))}
	}
	selector := flags.Arg(0)
	path, err := resolveReplay(selector, *dir, mode, stderr)
	if err != nil {
		return err
	}
	name := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	if *output == "" {
		*output = name + "." + *format
	}
	write := func(w io.Writer, match *timeline.Timeline) error { return page.Write(w, name, match) }
	switch *format {
	case "mp4":
		progress := stderr
		if *output == "-" {
			progress = io.Discard // Only diagnostics go to stderr then.
		}
		write = func(w io.Writer, match *timeline.Timeline) error { return writeVideo(w, match, *quality, progress) }
	case "json":
		write = writeTimeline
	}
	if *output == "-" {
		// A video can be too large to keep in memory. It is copied from a
		// temporary file once it is complete.
		err = writeCast(path, mode, *format == "mp4", stdoutTarget(stdout), write)
	} else {
		// A new file replaces an existing one only once it is complete.
		err = writeCast(path, mode, true, fileTarget(*output), write)
	}
	if err != nil {
		if path != selector {
			return fmt.Errorf("%s", text(err.Error()))
		}
		return err
	}
	if *output == "-" {
		return nil
	}
	// The file itself can go to stdout.
	_, err = fmt.Fprintf(stderr, "Wrote %s\n", text(*output))
	return err
}

// A castTarget writes the output of cast with the replay that it reads.
type castTarget func(input os.FileInfo, write func(io.Writer) error) error

// fileTarget leaves an existing file alone unless the whole new one can be written.
func fileTarget(name string) castTarget {
	return func(input os.FileInfo, write func(io.Writer) error) error {
		if err := replaceFile(name, input, write); err != nil {
			return fmt.Errorf("write %q: %w", name, err)
		}
		return nil
	}
}

func stdoutTarget(stdout io.Writer) castTarget {
	return func(input os.FileInfo, write func(io.Writer) error) error {
		// Stdout can be the replay, such as with >> match.replay.
		if file, ok := stdout.(*os.File); ok {
			if opened, err := file.Stat(); err == nil && os.SameFile(opened, input) {
				return fmt.Errorf("the output would overwrite the replay %q", input.Name())
			}
		}
		if err := write(stdout); err != nil {
			return fmt.Errorf("write to stdout: %w", err)
		}
		return nil
	}
}

// writeCast writes nothing unless the replay can be read. Unless it streams, it
// also writes nothing unless the whole output can be made first.
func writeCast(path string, crc parsers.CRCValidationMode, stream bool, target castTarget, write func(io.Writer, *timeline.Timeline) error) error {
	replay, input, err := parseReplayFile(path, crc, true)
	if err != nil {
		return err
	}
	match, err := timeline.Build(replay)
	if err != nil {
		return fmt.Errorf("timeline of %q: %w", path, err)
	}
	if stream {
		return target(input, func(w io.Writer) error { return write(w, match) })
	}
	var output bytes.Buffer
	if err := write(&output, match); err != nil {
		return err
	}
	return target(input, func(w io.Writer) error {
		_, err := output.WriteTo(w)
		return err
	})
}

// writeTimeline writes the timeline that the page plays, on one line, because
// its long lists of numbers would take most of the file when indented.
func writeTimeline(w io.Writer, match *timeline.Timeline) error {
	data, err := json.Marshal(match)
	if err != nil {
		return fmt.Errorf("encode JSON: %w", err)
	}
	_, err = w.Write(append(data, '\n'))
	return err
}

// writeVideo shows the progress on a terminal, because it can take minutes.
func writeVideo(w io.Writer, match *timeline.Timeline, quality string, stderr io.Writer) error {
	ctx, stop := signal.NotifyContext(context.Background(), stopSignals()...)
	defer stop()
	// If nobody reads the output anymore, writing fails instead of ending the
	// program, which has files to remove.
	closed := make(chan os.Signal, 1)
	signal.Notify(closed, syscall.SIGPIPE)
	defer signal.Stop(closed)
	var progress func(float64)
	if file, ok := stderr.(*os.File); ok {
		if info, err := file.Stat(); err == nil && info.Mode()&os.ModeCharDevice != 0 {
			shown := -1
			progress = func(done float64) {
				if percent := int(100 * done); percent != shown {
					shown = percent
					fmt.Fprintf(stderr, "\rMaking the video: %d%%", percent)
				}
			}
			defer fmt.Fprint(stderr, "\r\x1b[K")
		}
	}
	err := video.Write(ctx, interruptibleWriter{ctx, w}, match, quality, progress)
	if ctx.Err() != nil {
		return errors.New("interrupted")
	}
	return err
}

// An interruptibleWriter does not wait for a write once its context is done, for
// example to a pipe that nobody reads. That write can still go on, so nothing
// may be written afterwards.
type interruptibleWriter struct {
	ctx context.Context
	w   io.Writer
}

func (i interruptibleWriter) Write(data []byte) (int, error) {
	type result struct {
		n   int
		err error
	}
	written := make(chan result, 1)
	go func() {
		n, err := i.w.Write(data)
		written <- result{n, err}
	}()
	select {
	case r := <-written:
		return r.n, r.err
	case <-i.ctx.Done():
		return 0, i.ctx.Err()
	}
}

// stopSignals returns the signals that end the program, so that the browser can
// be closed first. Those that are ignored stay so, as with nohup.
func stopSignals() []os.Signal {
	signals := []os.Signal{syscall.SIGTERM}
	for _, other := range []os.Signal{os.Interrupt, syscall.SIGHUP} {
		if !signal.Ignored(other) {
			signals = append(signals, other)
		}
	}
	return signals
}

const castHelp = `Usage: rocket cast [options] <replay-file|latest|position|name>

Write a web page that plays the match from above or in 3D, a video of it in 3D,
or the match's playback timeline as JSON. The page is one file that works
offline. Videos need Chrome, Edge, Chromium, Brave or Firefox, which runs
without a window.

Options (must precede the file or selector):
  --format html|mp4|json        Write a web page, a video, or the timeline
                                (default: html)
  --quality low|medium|high|ultra
                                Quality of a video (default: high)
  -o file                       File to write, replacing an existing one, or -
                                for stdout (default: the replay's name with
                                .html, .mp4 or .json, in the current directory)
  --crc always|never|on-error   CRC validation (default: always)
  --dir directory               Library override (then ROCKET_REPLAY_DIR, then discovery)
  --help                        Show this help

Example: rocket cast match.replay
         rocket cast -o final.html latest
         rocket cast --format mp4 --quality high match.replay
         rocket cast --format json -o - match.replay
`
