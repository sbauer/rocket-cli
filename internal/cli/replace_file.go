package cli

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
)

// replaceFile creates a file or replaces its content. If that fails, an
// existing file keeps its content. It never writes to the replay, whatever name
// that has.
func replaceFile(name, replay string, write func(io.Writer) error) (err error) {
	previous, err := os.Stat(name)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err // The file can exist, and could even be the replay.
	}
	exists := err == nil
	if exists {
		// This fails for directories and for files that must not be changed.
		file, err := os.OpenFile(name, os.O_WRONLY, 0)
		if err != nil {
			return err
		}
		opened, err := file.Stat()
		if err != nil {
			file.Close()
			return err
		}
		// Only the opened file tells what names such as /dev/stdout lead to.
		input, err := os.Stat(replay)
		if err == nil && os.SameFile(opened, input) {
			err = fmt.Errorf("the page would overwrite the replay %q", replay)
		}
		if err != nil {
			file.Close()
			return err
		}
		if stdout, err := os.Stdout.Stat(); err == nil && os.SameFile(opened, stdout) {
			file.Close()
			return write(os.Stdout)
		}
		// Devices and pipes cannot be replaced, and neither can names such as
		// /dev/fd/3, which open another file.
		if !previous.Mode().IsRegular() || !os.SameFile(previous, opened) {
			return writeAndClose(file, write)
		}
		file.Close()
	}
	// Replace the page itself, not a link to it.
	if name, err = followLinks(name); err != nil {
		return err
	}

	// Only a file in the same directory is sure to be renamed in one step.
	temporary := filepath.Join(filepath.Dir(name), fmt.Sprintf(".rocket-%d.tmp", os.Getpid()))
	file, err := os.OpenFile(temporary, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	defer func() {
		if err != nil {
			os.Remove(temporary)
		}
	}()
	if err := writeAndClose(file, write); err != nil {
		return err
	}
	if exists {
		if err := os.Chmod(temporary, previous.Mode().Perm()); err != nil {
			return err
		}
	}
	return os.Rename(temporary, name)
}

// followLinks returns the path of the file that a name leads to, which does not
// have to exist. Directories are resolved before the ".." after them, because
// the parent of a linked directory is not where the link is.
func followLinks(name string) (string, error) {
	for {
		resolved, err := filepath.EvalSymlinks(name)
		if !errors.Is(err, fs.ErrNotExist) {
			return resolved, err
		}
		directory, file := filepath.Split(name)
		if directory == "" {
			directory = "."
		}
		if directory, err = filepath.EvalSymlinks(directory); err != nil {
			return "", err
		}
		name = filepath.Join(directory, file)
		target, err := os.Readlink(name)
		if err != nil {
			return name, nil // Nothing has this name yet.
		}
		if !filepath.IsAbs(target) {
			target = directory + string(filepath.Separator) + target
		}
		name = target
	}
}

func writeAndClose(file *os.File, write func(io.Writer) error) error {
	err := write(file)
	if closeErr := file.Close(); err == nil {
		err = closeErr
	}
	return err
}
