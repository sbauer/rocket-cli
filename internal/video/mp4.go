package video

import (
	"bytes"
	"encoding/binary"
	"errors"
	"io"
)

// A track is what an MP4 file says about its H.264 pictures, which all take
// the same time.
type track struct {
	width, height, rate int
	config              []byte // The decoder configuration (avcC).
	color               *color
	samples             []sample
}

type sample struct {
	size uint32
	key  bool // Whether playback can start here.
}

// A color has the code points of ISO/IEC 23091-2.
type color struct {
	primaries, transfer, matrix uint16
	fullRange                   bool
}

const ticks = 512 // Of the media clock for each picture.

// writeMP4 writes a file with one video track. The index comes first, so that a
// player can start before it has the whole file.
func writeMP4(w io.Writer, t *track, media io.Reader) error {
	if len(t.samples) == 0 || len(t.config) == 0 {
		return errors.New("the video has no pictures")
	}
	start := box("ftyp", []byte("isom"), be32(512), []byte("isomiso2avc1mp41"))
	var size int64
	for _, s := range t.samples {
		size += int64(s.size)
	}
	// Offsets have a fixed size, so the index is as long with any of them.
	mediaStart := int64(len(start)+len(t.index(0))) + 16
	start = append(start, t.index(mediaStart)...)
	start = append(start, be32(1)...) // A 64-bit size follows the name.
	start = append(start, "mdat"...)
	start = binary.BigEndian.AppendUint64(start, uint64(size+16))
	if _, err := w.Write(start); err != nil {
		return err
	}
	copied, err := io.Copy(w, media)
	if err == nil && copied != size {
		err = io.ErrUnexpectedEOF
	}
	return err
}

// index returns the moov box for pictures that start at an offset in the file.
func (t *track) index(offset int64) []byte {
	const movieScale = 1000
	count := len(t.samples)
	matrix := bytes.Join([][]byte{be32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000)}, nil)
	duration := uint32(int64(count) * movieScale / int64(t.rate))

	entry := [][]byte{
		make([]byte, 6), be16(1), make([]byte, 16), be16(uint16(t.width), uint16(t.height)),
		be32(72<<16, 72<<16, 0), be16(1), make([]byte, 32), be16(24, 0xffff), box("avcC", t.config),
	}
	if t.color != nil {
		full := byte(0)
		if t.color.fullRange {
			full = 0x80
		}
		entry = append(entry, box("colr", []byte("nclx"), be16(t.color.primaries, t.color.transfer, t.color.matrix), []byte{full}))
	}

	var sizes, keys, offsets []byte
	for i, s := range t.samples {
		if i%t.rate == 0 { // Each second is a chunk.
			offsets = binary.BigEndian.AppendUint64(offsets, uint64(offset))
		}
		if s.key {
			keys = append(keys, be32(uint32(i+1))...)
		}
		sizes = append(sizes, be32(s.size)...)
		offset += int64(s.size)
	}
	chunks := len(offsets) / 8
	perChunk := be32(1, uint32(t.rate), 1)
	if rest := count % t.rate; chunks == 1 {
		perChunk = be32(1, uint32(count), 1)
	} else if rest != 0 {
		perChunk = append(perChunk, be32(uint32(chunks), uint32(rest), 1)...)
	}

	return box("moov",
		box("mvhd", be32(0, 0, 0, movieScale, duration, 0x10000), be16(0x100), make([]byte, 10), matrix, make([]byte, 24), be32(2)),
		box("trak",
			box("tkhd", be32(3, 0, 0, 1, 0, duration, 0, 0, 0, 0), matrix, be32(uint32(t.width)<<16, uint32(t.height)<<16)),
			box("mdia",
				box("mdhd", be32(0, 0, 0, uint32(t.rate)*ticks, uint32(count)*ticks), be16(0x55c4, 0)), // The language is "und".
				box("hdlr", be32(0, 0), []byte("vide"), make([]byte, 12), []byte("Video\x00")),
				box("minf",
					box("vmhd", be32(1, 0, 0)),
					box("dinf", box("dref", be32(0, 1), box("url ", be32(1)))),
					box("stbl",
						box("stsd", be32(0, 1), box("avc1", entry...)),
						box("stts", be32(0, 1, uint32(count), ticks)),
						box("stss", be32(0, uint32(len(keys)/4)), keys),
						box("stsc", be32(0, uint32(len(perChunk)/12)), perChunk),
						box("stsz", be32(0, 0, uint32(count)), sizes),
						box("co64", be32(0, uint32(chunks)), offsets),
					),
				),
			),
		),
	)
}

func box(name string, parts ...[]byte) []byte {
	content := bytes.Join(parts, nil)
	return append(append(be32(uint32(len(content)+8)), name...), content...)
}

func be16(values ...uint16) []byte {
	var out []byte
	for _, value := range values {
		out = binary.BigEndian.AppendUint16(out, value)
	}
	return out
}

func be32(values ...uint32) []byte {
	var out []byte
	for _, value := range values {
		out = binary.BigEndian.AppendUint32(out, value)
	}
	return out
}
