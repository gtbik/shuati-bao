package main

import (
	"embed"
	"fmt"
	"io"
	"io/fs"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"syscall"
	"time"
	"unsafe"

	"github.com/jchv/go-webview2"
)

//go:embed all:www
var embeddedWWW embed.FS

var storeMu sync.Mutex

func getAppDataDir() string {
	base := os.Getenv("LOCALAPPDATA")
	if base == "" {
		home, _ := os.UserHomeDir()
		base = filepath.Join(home, "AppData", "Local")
	}
	dir := filepath.Join(base, "ShuatiBao")
	_ = os.MkdirAll(dir, 0o755)
	return dir
}

func showErrorBox(title, msg string) {
	user32 := syscall.NewLazyDLL("user32.dll")
	msgBox := user32.NewProc("MessageBoxW")
	tPtr, _ := syscall.UTF16PtrFromString(title)
	mPtr, _ := syscall.UTF16PtrFromString(msg)
	_, _, _ = msgBox.Call(0, uintptr(unsafe.Pointer(mPtr)), uintptr(unsafe.Pointer(tPtr)), 0x10)
}

func startLocalServer(dataDir string) (string, error) {
	wwwFS, err := fs.Sub(embeddedWWW, "www")
	if err != nil {
		return "", err
	}
	fileServer := http.FileServer(http.FS(wwwFS))
	storePath := filepath.Join(dataDir, "store.json")

	httpClient := &http.Client{
		Timeout: 12 * time.Second,
	}

	mux := http.NewServeMux()

	// CORS-free native network fetch bridge for online question bank search & URL import
	mux.HandleFunc("/__win_fetch", func(w http.ResponseWriter, r *http.Request) {
		target := strings.TrimSpace(r.URL.Query().Get("url"))
		parsed, err := url.Parse(target)
		if err != nil || (parsed.Scheme != "http" && parsed.Scheme != "https") {
			http.Error(w, "无效的链接地址", http.StatusBadRequest)
			return
		}
		req, err := http.NewRequestWithContext(r.Context(), http.MethodGet, target, nil)
		if err != nil {
			http.Error(w, err.Error(), http.StatusBadRequest)
			return
		}
		req.Header.Set("User-Agent", "ShuatiBao-Windows/1.0")
		req.Header.Set("Accept", "application/json, text/plain, */*")

		resp, err := httpClient.Do(req)
		if err != nil {
			http.Error(w, fmt.Sprintf("联网请求失败: %v", err), http.StatusBadGateway)
			return
		}
		defer resp.Body.Close()

		body, err := io.ReadAll(io.LimitReader(resp.Body, 10*1024*1024))
		if err != nil {
			http.Error(w, fmt.Sprintf("读取响应失败: %v", err), http.StatusBadGateway)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		w.WriteHeader(resp.StatusCode)
		_, _ = w.Write(body)
	})

	// Disk-backed state & custom question bank persistence (%LOCALAPPDATA%\ShuatiBao\store.json)
	mux.HandleFunc("/__win_store", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Cache-Control", "no-store")
		switch r.Method {
		case http.MethodGet:
			storeMu.Lock()
			data, err := os.ReadFile(storePath)
			storeMu.Unlock()
			if err != nil {
				_, _ = w.Write([]byte("{}"))
				return
			}
			_, _ = w.Write(data)
		case http.MethodPost:
			body, err := io.ReadAll(io.LimitReader(r.Body, 20*1024*1024))
			if err != nil {
				http.Error(w, err.Error(), http.StatusBadRequest)
				return
			}
			storeMu.Lock()
			tmp := storePath + ".tmp"
			writeErr := os.WriteFile(tmp, body, 0o644)
			if writeErr == nil {
				writeErr = os.Rename(tmp, storePath)
			}
			storeMu.Unlock()
			if writeErr != nil {
				http.Error(w, writeErr.Error(), http.StatusInternalServerError)
				return
			}
			_, _ = w.Write([]byte(`{"ok":true}`))
		default:
			http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		}
	})

	// Inject Windows flag into index.html cleanly while serving all other assets
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/" || r.URL.Path == "/index.html" {
			raw, err := fs.ReadFile(wwwFS, "index.html")
			if err != nil {
				http.Error(w, "index.html not found", http.StatusInternalServerError)
				return
			}
			injected := strings.Replace(
				string(raw),
				"<head>",
				"<head><script>window.__SHUATIBAO_WIN__=true;</script>",
				1,
			)
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			_, _ = w.Write([]byte(injected))
			return
		}
		fileServer.ServeHTTP(w, r)
	})

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return "", err
	}
	srv := &http.Server{Handler: mux}
	go func() {
		_ = srv.Serve(ln)
	}()

	return "http://" + ln.Addr().String() + "/", nil
}

func main() {
	dataDir := getAppDataDir()
	appURL, err := startLocalServer(dataDir)
	if err != nil {
		showErrorBox("刷题宝启动失败", fmt.Sprintf("无法启动内置本地服务：%v", err))
		return
	}

	w := webview2.NewWithOptions(webview2.WebViewOptions{
		Debug:     false,
		AutoFocus: true,
		DataPath:  filepath.Join(dataDir, "WebView2"),
		WindowOptions: webview2.WindowOptions{
			Title:  "刷题宝 · 专业刷题软件",
			Width:  1220,
			Height: 820,
			IconId: 1,
			Center: true,
		},
	})
	if w == nil {
		showErrorBox(
			"缺少 WebView2 运行环境",
			"未检测到 Microsoft Edge WebView2 Runtime。\nWindows 11 默认自带，如使用旧版 Windows 10 请先安装微软官方 WebView2 Runtime 后重试。",
		)
		return
	}
	defer w.Destroy()

	w.Navigate(appURL)
	w.Run()
}
