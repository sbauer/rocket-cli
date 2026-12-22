package video

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

// BrowserVariable names the browser to use instead of an installed one.
const BrowserVariable = "ROCKET_BROWSER"

// findBrowsers returns the browsers to try, in order.
func findBrowsers() ([]string, error) {
	if name := os.Getenv(BrowserVariable); name != "" {
		path, err := exec.LookPath(name)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", BrowserVariable, err)
		}
		return []string{path}, nil
	}
	var found []string
	for _, name := range browserNames() {
		if path, err := exec.LookPath(name); err == nil {
			found = append(found, path)
		}
	}
	if len(found) == 0 {
		return nil, errors.New("videos need Chrome, Edge, Chromium, Brave or Firefox; install one, or set " + BrowserVariable + " to its program")
	}
	return found, nil
}

func browserNames() []string {
	var names []string
	switch runtime.GOOS {
	case "darwin":
		home, _ := os.UserHomeDir()
		for _, app := range []string{"Google Chrome", "Microsoft Edge", "Chromium", "Brave Browser", "Firefox"} {
			program := app
			if app == "Firefox" {
				program = "firefox"
			}
			for _, root := range []string{"/", home} {
				names = append(names, filepath.Join(root, "Applications", app+".app", "Contents", "MacOS", program))
			}
		}
	case "windows":
		for _, name := range []string{
			`Google\Chrome\Application\chrome.exe`, `Microsoft\Edge\Application\msedge.exe`,
			`BraveSoftware\Brave-Browser\Application\brave.exe`, `Mozilla Firefox\firefox.exe`,
		} {
			for _, root := range []string{"ProgramFiles", "ProgramFiles(x86)", "LocalAppData"} {
				if directory := os.Getenv(root); directory != "" {
					names = append(names, filepath.Join(directory, name))
				}
			}
		}
	default:
		names = []string{"google-chrome", "google-chrome-stable", "microsoft-edge", "chromium", "chromium-browser", "brave-browser", "firefox"}
	}
	return names
}

// firefoxSettings keep a new profile from using the network for itself.
const firefoxSettings = `user_pref("app.normandy.enabled", false);
user_pref("app.update.enabled", false);
user_pref("browser.aboutwelcome.enabled", false);
user_pref("browser.safebrowsing.malware.enabled", false);
user_pref("browser.safebrowsing.phishing.enabled", false);
user_pref("browser.shell.checkDefaultBrowser", false);
user_pref("datareporting.healthreport.uploadEnabled", false);
user_pref("datareporting.policy.dataSubmissionEnabled", false);
user_pref("extensions.update.enabled", false);
user_pref("network.captive-portal-service.enabled", false);
user_pref("network.connectivity-service.enabled", false);
user_pref("services.settings.server", "http://127.0.0.1:9/");
user_pref("toolkit.telemetry.enabled", false);
`

// openPage starts a browser without a window, and with an empty profile of its
// own in a directory.
func openPage(ctx context.Context, browser, profile, url string) (*exec.Cmd, error) {
	var args []string
	if strings.Contains(strings.ToLower(filepath.Base(browser)), "firefox") {
		if err := os.WriteFile(filepath.Join(profile, "user.js"), []byte(firefoxSettings), 0o600); err != nil {
			return nil, err
		}
		args = []string{"--headless", "--no-remote", "--profile", profile}
		if runtime.GOOS == "windows" {
			args = append(args, "--wait-for-browser")
		}
	} else {
		args = []string{
			"--headless=new", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
			"--disable-background-networking", "--disable-component-update", "--disable-extensions", "--disable-sync",
			"--disable-background-timer-throttling", "--disable-renderer-backgrounding",
			// Computers without a graphics card draw with the processor. This is
			// only for pages that can be trusted, such as ours.
			"--enable-unsafe-swiftshader",
		}
	}
	cmd := exec.CommandContext(ctx, browser, append(args, url)...)
	return cmd, cmd.Start()
}
