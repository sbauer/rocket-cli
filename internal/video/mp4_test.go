package video

import (
	"bytes"
	"encoding/binary"
	"strings"
	"testing"
)

// find returns the content of a box in a path such as "moov/trak".
func find(t *testing.T, data []byte, path string) []byte {
	t.Helper()
	for _, name := range strings.Split(path, "/") {
		found := false
		for len(data) >= 8 && !found {
			size, start := uint64(binary.BigEndian.Uint32(data)), uint64(8)
			if size == 1 {
				size, start = binary.BigEndian.Uint64(data[8:]), 16
			}
			if size < start || size > uint64(len(data)) {
				t.Fatalf("box %q in %q has size %d of %d", data[4:8], path, size, len(data))
			}
			if string(data[4:8]) == name {
				data, found = data[start:size], true
			} else {
				data = data[size:]
			}
		}
		if !found {
			t.Fatalf("no box %q in %q", name, path)
		}
	}
	return data
}

func numbers(data []byte) []uint32 {
	var out []uint32
	for ; len(data) >= 4; data = data[4:] {
		out = append(out, binary.BigEndian.Uint32(data))
	}
	return out
}

// pictures returns the pictures that the index of a video points at.
func pictures(t *testing.T, file []byte) []string {
	t.Helper()
	const table = "moov/trak/mdia/minf/stbl/"
	sizes := numbers(find(t, file, table+"stsz"))[3:]
	groups := numbers(find(t, file, table+"stsc"))[2:]
	offsets := find(t, file, table+"co64")[8:]
	var out []string
	for chunk := uint32(1); len(offsets) > 0; chunk++ {
		if len(groups) >= 6 && groups[3] == chunk {
			groups = groups[3:]
		}
		at := binary.BigEndian.Uint64(offsets)
		offsets = offsets[8:]
		for i := uint32(0); i < groups[1]; i++ {
			size := uint64(sizes[0])
			out = append(out, string(file[at:at+size]))
			sizes, at = sizes[1:], at+size
		}
	}
	if len(sizes) != 0 {
		t.Errorf("%d pictures are in no chunk", len(sizes))
	}
	return out
}

func TestWriteMP4(t *testing.T) {
	for _, count := range []int{1, 29, 30, 31, 60, 95} {
		var media bytes.Buffer
		var want []string
		video := &track{width: 1280, height: 720, rate: 30, config: []byte("config"), color: &color{1, 1, 1, false}}
		for i := range count {
			picture := strings.Repeat(string(rune('A'+i%26)), i%7+1)
			media.WriteString(picture)
			want = append(want, picture)
			video.samples = append(video.samples, sample{uint32(len(picture)), i%30 == 0})
		}
		var file bytes.Buffer
		if err := writeMP4(&file, video, &media); err != nil {
			t.Fatal(err)
		}
		if got := pictures(t, file.Bytes()); strings.Join(got, " ") != strings.Join(want, " ") {
			t.Errorf("%d pictures: got %q, want %q", count, got, want)
		}
		times := numbers(find(t, file.Bytes(), "moov/trak/mdia/minf/stbl/stts"))
		header := numbers(find(t, file.Bytes(), "moov/trak/mdia/mdhd"))
		if times[2] != uint32(count) || times[3]*30 != header[3] || header[4] != header[3]*uint32(count)/30 {
			t.Errorf("%d pictures: times %v, header %v", count, times, header)
		}
		if keys := numbers(find(t, file.Bytes(), "moov/trak/mdia/minf/stbl/stss")); int(keys[1]) != (count+29)/30 || keys[2] != 1 {
			t.Errorf("%d pictures: keys %v", count, keys)
		}
	}
}

func TestWriteMP4Errors(t *testing.T) {
	picture := []sample{{size: 4, key: true}}
	for name, tt := range map[string]struct {
		video track
		media string
	}{
		"no pictures":   {track{rate: 30, config: []byte("config")}, ""},
		"no config":     {track{rate: 30, samples: picture}, "1234"},
		"missing media": {track{rate: 30, config: []byte("config"), samples: picture}, "12"},
	} {
		t.Run(name, func(t *testing.T) {
			if err := writeMP4(&bytes.Buffer{}, &tt.video, strings.NewReader(tt.media)); err == nil {
				t.Error("got no error")
			}
		})
	}
}
