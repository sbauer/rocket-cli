package cli

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/sbauer/go-rocket/parsers"
	"github.com/sbauer/go-rocket/timeline"

	"github.com/sbauer/rocket-cli/internal/page"
)

func cast(args []string, stdout, stderr io.Writer) error {
	flags := flag.NewFlagSet("cast", flag.ContinueOnError)
	flags.SetOutput(io.Discard)
	crc := flags.String("crc", "always", "CRC validation: always, never, or on-error")
	dir := flags.String("dir", "", "Replay library directory")
	output := flags.String("o", "", "Page to write")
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
	selector := flags.Arg(0)
	path, err := resolveReplay(selector, *dir, mode, stderr)
	if err != nil {
		return err
	}
	name := strings.TrimSuffix(filepath.Base(path), filepath.Ext(path))
	if *output == "" {
		*output = name + ".html"
	}
	if err := writeCast(path, *output, name, mode); err != nil {
		if path != selector {
			return fmt.Errorf("%s", text(err.Error()))
		}
		return err
	}
	// The page itself can go to stdout.
	_, err = fmt.Fprintf(stderr, "Wrote %s\n", text(*output))
	return err
}

// writeCast leaves an existing page alone unless the whole new page can be written.
func writeCast(path, output, title string, crc parsers.CRCValidationMode) error {
	if in, err := os.Stat(path); err == nil {
		if out, err := os.Stat(output); err == nil && os.SameFile(in, out) {
			return fmt.Errorf("the page would overwrite the replay %q", path)
		}
	}
	replay, err := parseReplay(path, crc, true)
	if err != nil {
		return err
	}
	match, err := timeline.Build(replay)
	if err != nil {
		return fmt.Errorf("timeline of %q: %w", path, err)
	}
	if err := replaceFile(output, func(w io.Writer) error { return page.Write(w, title, match) }); err != nil {
		return fmt.Errorf("write page: %w", err)
	}
	return nil
}

const castHelp = `Usage: rocket cast [options] <replay-file|latest|position|name>

Write a web page that plays the match from above. The page is one file that
works offline.

Options (must precede the file or selector):
  -o file                       Page to write, replacing an existing one
                                (default: the replay's name with .html, in the
                                current directory)
  --crc always|never|on-error   CRC validation (default: always)
  --dir directory               Library override (then ROCKET_REPLAY_DIR, then discovery)
  --help                        Show this help

Example: rocket cast match.replay
         rocket cast -o final.html latest
`
