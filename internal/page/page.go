// Package page writes a timeline as a web page that plays it, and as one that
// makes a video of it.
package page

import (
	"embed"
	"encoding/json"
	"html/template"
	"io"

	"github.com/sbauer/go-rocket/timeline"
)

//go:embed *.html *.css playback.js field.js tags.js renderer.js scene.js arena.js effects.js scene3d.js cameras.js view3d.js broadcast.js keys.js app.js video.js
var files embed.FS

var pages = template.Must(template.ParseFS(files, "page.html", "video.html"))

// Write writes a page that needs no other files or network access.
func Write(w io.Writer, title string, match *timeline.Timeline) error {
	style, err := files.ReadFile("style.css")
	if err != nil {
		return err
	}
	return write(w, "page.html", match, map[string]any{"Title": title, "Style": template.CSS(style)},
		"playback.js", "field.js", "tags.js", "renderer.js", "scene.js", "arena.js", "effects.js", "scene3d.js", "cameras.js", "view3d.js", "broadcast.js", "keys.js", "app.js")
}

// Video says how to draw and encode a video.
type Video struct {
	Width   int    `json:"width"`
	Height  int    `json:"height"`
	Rate    int    `json:"rate"`    // In pictures per second.
	Bitrate int    `json:"bitrate"` // In bits per second.
	Codec   string `json:"codec"`
	Scene   string `json:"scene"` // One of the qualities of the 3D view.
}

// WriteVideo writes a page that sends a video of the match to its server.
func WriteVideo(w io.Writer, match *timeline.Timeline, format Video) error {
	data, err := json.Marshal(format)
	if err != nil {
		return err
	}
	return write(w, "video.html", match, map[string]any{"Format": template.JS(data)},
		"playback.js", "field.js", "tags.js", "renderer.js", "scene.js", "arena.js", "effects.js", "scene3d.js", "cameras.js", "view3d.js", "broadcast.js", "video.js")
}

func write(w io.Writer, name string, match *timeline.Timeline, values map[string]any, names ...string) error {
	// Marshal escapes <, > and &, so names cannot end the script element.
	data, err := json.Marshal(match)
	if err != nil {
		return err
	}
	var scripts []template.JS
	for _, name := range names {
		script, err := files.ReadFile(name)
		if err != nil {
			return err
		}
		scripts = append(scripts, template.JS(script))
	}
	values["Timeline"] = template.JS(data)
	values["Scripts"] = scripts
	return pages.ExecuteTemplate(w, name, values)
}
