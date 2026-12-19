package main

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRouteStreamFIFOAndCancel(t *testing.T) {
	entered := make(chan string, 8)
	release := make(chan struct{}, 8)
	upstream := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		entered <- r.URL.RawQuery
		select {
		case <-release:
		case <-r.Context().Done():
			return
		}
		_, _ = io.WriteString(w, `{"DistanceM":123,"Route":[[55,49],[55.1,49.1]]}`)
	}))
	defer upstream.Close()
	defer close(release)
	dst, _ := url.Parse(upstream.URL)
	server := httptest.NewServer(handler("", dst))
	defer server.Close()
	client := &http.Client{Timeout: 4 * time.Second}
	start := func(ctx context.Context, id string) (*http.Response, *bufio.Reader) {
		t.Helper()
		req, _ := http.NewRequestWithContext(ctx, "GET", server.URL+"/api/route?id="+id, nil)
		req.Header.Set("Accept", routeStream)
		resp, err := client.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { resp.Body.Close() })
		return resp, bufio.NewReader(resp.Body)
	}
	event := func(reader *bufio.Reader, want string) {
		t.Helper()
		line, err := reader.ReadString('\n')
		if err != nil || line != "event: "+want+"\n" {
			t.Fatalf("wanted %s, got %q %v", want, line, err)
		}
		payload, err := reader.ReadString('\n')
		if err != nil || !strings.HasPrefix(payload, "data: ") {
			t.Fatalf("bad event data %q %v", payload, err)
		}
		if want == "result" && !strings.Contains(payload, `"DistanceM":123`) {
			t.Fatalf("bad result %q", payload)
		}
		_, _ = reader.ReadString('\n')
	}
	firstIn := func(want string) {
		t.Helper()
		select {
		case got := <-entered:
			if got != "id="+want {
				t.Fatalf("wanted %s, got %s", want, got)
			}
		case <-time.After(750 * time.Millisecond):
			t.Fatal("router was not called")
		}
	}
	_, a := start(context.Background(), "a")
	event(a, "running")
	firstIn("a")
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	_, b := start(ctx, "b")
	event(b, "queued")
	_, c := start(context.Background(), "c")
	event(c, "queued")
	full, _ := start(context.Background(), "full")
	if full.StatusCode != 503 {
		t.Fatalf("fourth request must not be queued: %d", full.StatusCode)
	}
	cancel()
	var d *bufio.Reader
	for i := 0; i < 40; i++ {
		resp, reader := start(context.Background(), "d")
		if resp.StatusCode == 200 {
			d = reader
			break
		}
		resp.Body.Close()
		time.Sleep(10 * time.Millisecond)
	}
	if d == nil {
		t.Fatal("cancelled job did not free its slot")
	}
	event(d, "queued")
	select {
	case got := <-entered:
		t.Fatalf("concurrent upstream work: %s", got)
	default:
	}
	release <- struct{}{}
	event(a, "result")
	event(c, "running")
	firstIn("c")
	release <- struct{}{}
	event(c, "result")
	event(d, "running")
	firstIn("d")
	release <- struct{}{}
	event(d, "result")
}

func TestRouteMemorySampler(t *testing.T) {
	dir := t.TempDir()
	write := func(name, value string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(value), 0600); err != nil {
			t.Fatal(err)
		}
	}
	write("memory.current", "387973120\n")
	write("memory.pressure", "some avg10=9.00 avg60=2.00 avg300=0.11 total=99\n")
	write("memory.events", "high 200\noom_kill 4\n")
	now := time.Date(2026, 12, 19, 16, 0, 0, 0, time.UTC)
	s := memorySampler{root: dir}
	var values = map[string]int{}
	sink := func(x countRow) {
		if x.Cell != "h19" || x.Day != "2026-12-19" {
			t.Fatalf("unexpected key %#v", x)
		}
		values[x.Kind] += x.N
	}
	s.sample(now, sink)
	if values["op_mem_high"] != 0 || values["op_oom"] != 0 {
		t.Fatal("old events are not new failures")
	}
	write("memory.events", "high 210\noom_kill 5\n")
	s.sample(now, sink)
	if values["op_mem_samples"] != 2 || values["op_mem_mb"] != 740 || values["op_mem_pressure"] != 2 || values["op_mem_high"] != 10 || values["op_oom"] != 1 {
		t.Fatal(values)
	}
}
