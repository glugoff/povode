package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"sync"
	"time"
)

const routeStream = "text/event-stream"
const maxRouteBody = 4 << 20

type routeTicket struct {
	ready  chan struct{}
	active bool
}
type routeGate struct {
	mu     sync.Mutex
	active bool
	wait   []*routeTicket
}

func (g *routeGate) enter(mayWait bool) (*routeTicket, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	t := &routeTicket{ready: make(chan struct{})}
	if !g.active {
		g.active, t.active = true, true
		close(t.ready)
		return t, false
	}
	if !mayWait || len(g.wait) >= 2 {
		return nil, false
	}
	g.wait = append(g.wait, t)
	return t, true
}
func (g *routeGate) leave(t *routeTicket) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if !t.active {
		for i, q := range g.wait {
			if q == t {
				copy(g.wait[i:], g.wait[i+1:])
				g.wait[len(g.wait)-1] = nil
				g.wait = g.wait[:len(g.wait)-1]
				break
			}
		}
		return
	}
	if len(g.wait) == 0 {
		g.active = false
		return
	}
	next := g.wait[0]
	g.wait[0] = nil
	g.wait = g.wait[1:]
	next.active = true
	close(next.ready)
}

type routeObservation struct {
	status                     int
	code                       string
	waited, rejected, canceled bool
	waiting, running           time.Duration
}
type observationKey struct{}

func observeRoute(r *http.Request) *routeObservation {
	if o, ok := r.Context().Value(observationKey{}).(*routeObservation); ok {
		return o
	}
	return &routeObservation{}
}
func streamRoute(w http.ResponseWriter, r *http.Request, t *routeTicket, queued bool, transport http.RoundTripper, backend *url.URL, o *routeObservation) {
	ctrl := http.NewResponseController(w)
	// The regular write limit is 17 s, independent of time already spent in the queue.
	_ = ctrl.SetWriteDeadline(time.Now().Add(27 * time.Second))
	w.Header().Set("Content-Type", routeStream)
	w.Header().Set("Cache-Control", "no-store, no-transform")
	flush := func(event string) bool {
		if _, err := io.WriteString(w, "event: "+event+"\ndata: {}\n\n"); err != nil {
			return false
		}
		return ctrl.Flush() == nil
	}
	fail := func(status int, code, message string) {
		o.status, o.code = status, code
		data, _ := json.Marshal(map[string]string{"code": code, "error": message})
		_, _ = fmt.Fprintf(w, "event: result\ndata: {\"status\":%d,\"body\":%s}\n\n", status, data)
		_ = ctrl.Flush()
	}
	start := time.Now()
	if queued {
		o.waited = true
		if !flush("queued") {
			o.canceled = true
			return
		}
		timer := time.NewTimer(10 * time.Second)
		defer timer.Stop()
		select {
		case <-r.Context().Done():
			o.canceled = true
			o.waiting = time.Since(start)
			return
		case <-timer.C:
			o.waiting = time.Since(start)
			fail(503, "queue_timeout", "Не дождался очереди. Нажми точку ещё раз.")
			return
		case <-t.ready:
			o.waiting = time.Since(start)
		}
	}
	if r.Context().Err() != nil || !flush("running") {
		o.canceled = true
		return
	}
	started := time.Now()
	defer func() { o.running = time.Since(started) }()
	ctx, cancel := context.WithTimeout(r.Context(), 14*time.Second)
	defer cancel()
	target := *backend
	target.Path = "/api/route"
	target.RawQuery = r.URL.RawQuery
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, target.String(), nil)
	if err != nil {
		fail(503, "router_unavailable", "Расчёт маршрутов временно недоступен.")
		return
	}
	resp, err := transport.RoundTrip(req)
	if err != nil {
		if r.Context().Err() != nil {
			o.canceled = true
			return
		}
		fail(503, "router_unavailable", "Расчёт маршрутов временно недоступен.")
		return
	}
	defer resp.Body.Close()
	if resp.ContentLength < 0 || resp.ContentLength > maxRouteBody {
		fail(503, "route_other", "Не удалось получить линию маршрута.")
		return
	}
	o.status = resp.StatusCode
	if resp.StatusCode != 200 {
		data, err := io.ReadAll(io.LimitReader(resp.Body, 4097))
		var msg struct {
			Code  string
			Error string
		}
		if err != nil || len(data) > 4096 || json.Unmarshal(data, &msg) != nil || msg.Error == "" {
			fail(503, "route_other", "Не удалось получить результат расчёта.")
			return
		}
		fail(resp.StatusCode, msg.Code, msg.Error)
		return
	}
	// The private router returns compact single-line JSON with a known length.
	// Forward it as it arrives instead of keeping a second copy in Go memory.
	if _, err = fmt.Fprintf(w, "event: result\ndata: {\"status\":%d,\"body\":", resp.StatusCode); err == nil {
		_, err = io.CopyN(w, resp.Body, resp.ContentLength)
	}
	if err == nil {
		_, err = io.WriteString(w, "}\n\n")
	}
	if err != nil {
		o.status = 0
		if r.Context().Err() != nil {
			o.canceled = true
		} else {
			o.status, o.code = 503, "router_unavailable"
		}
		return
	}
	_ = ctrl.Flush()
}
