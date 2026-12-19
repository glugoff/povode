package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"math"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type countKey struct {
	Day  string
	Kind string
	Cell string
}
type countRow struct {
	countKey
	N int
}

var moscow = time.FixedZone("MSK", 3*60*60)

func trackedResponse(next http.ResponseWriter) *countResponse {
	return &countResponse{ResponseWriter: next}
}

type countResponse struct {
	http.ResponseWriter
	code    int
	capture bool
	body    []byte
}

func (w *countResponse) Unwrap() http.ResponseWriter { return w.ResponseWriter }
func (w *countResponse) WriteHeader(code int) {
	if code >= 200 && w.code == 0 {
		w.code = code
	}
	w.ResponseWriter.WriteHeader(code)
}
func (w *countResponse) Write(data []byte) (int, error) {
	if w.code == 0 {
		w.code = 200
	}
	if w.capture && (w.code == 422 || w.code == 503) && len(w.body)+len(data) <= 4096 {
		w.body = append(w.body, data...)
	}
	return w.ResponseWriter.Write(data)
}

func routeCells(vals url.Values) []string {
	var seen []string
	for _, key := range []string{"a", "b"} {
		lat, e1 := strconv.ParseFloat(vals.Get(key+"lat"), 64)
		lon, e2 := strconv.ParseFloat(vals.Get(key+"lon"), 64)
		if e1 != nil || e2 != nil || math.IsNaN(lat) || math.IsNaN(lon) || math.Abs(lat) > 85 || math.Abs(lon) > 180 {
			continue
		}
		cell := strconv.Itoa(int(math.Floor(lat))) + "," + strconv.Itoa(int(math.Floor(lon)))
		if len(seen) == 0 || seen[0] != cell {
			seen = append(seen, cell)
		}
	}
	return seen
}

func collectStats(next http.Handler, dest *url.URL) http.Handler {
	queue := make(chan countRow, 512)
	target := *dest
	target.Path = "/internal/counts"
	ticker := time.NewTicker(3 * time.Second)
	client := &http.Client{Transport: &http.Transport{Proxy: nil, MaxIdleConns: 1, MaxConnsPerHost: 1, IdleConnTimeout: 25 * time.Second}, Timeout: 2 * time.Second,
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	go func() {
		points := make(map[countKey]int)
		merge := func(row countRow) {
			if len(points) < 1024 || points[row.countKey] > 0 {
				points[row.countKey] = min(100000, points[row.countKey]+row.N)
			}
		}
		sampler := memorySampler{root: "/sys/fs/cgroup/system.slice/water-distance-router.service"}
		var nextSample time.Time
		for {
			select {
			case row := <-queue:
				merge(row)
			case at := <-ticker.C:
				if !at.Before(nextSample) {
					sampler.sample(at, merge)
					nextSample = at.Add(time.Minute)
				}
				if len(points) == 0 {
					continue
				}
				rows := make([]countRow, 0, len(points))
				for k, n := range points {
					rows = append(rows, countRow{k, n})
				}
				data, _ := json.Marshal(rows)
				resp, err := client.Post(target.String(), "application/json", bytes.NewReader(data))
				// An unreachable analytics collector must not slow down the map.
				// Do not retry ambiguous writes; prevent double counting.
				if err == nil {
					_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 1024))
					_ = resp.Body.Close()
				}
				clear(points)
			}
		}
	}()
	enqueue := func(row countRow) {
		select {
		case queue <- row:
		default:
		}
	}
	return statsWithOps(next, func(k countKey) { enqueue(countRow{k, 1}) }, enqueue, time.Now)
}

func statsHandler(next http.Handler, add func(countKey), now func() time.Time) http.Handler {
	return statsWithOps(next, add, func(countRow) {}, now)
}

func statsWithOps(next http.Handler, add func(countKey), addOps func(countRow), now func() time.Time) http.Handler {
	return http.HandlerFunc(func(out http.ResponseWriter, r *http.Request) {
		p := r.URL.Path
		isHome := r.Method == "GET" && p == "/" && (r.Header.Get("Sec-Fetch-Mode") == "navigate" || strings.Contains(r.Header.Get("Accept"), "text/html"))
		isCalc := r.Method == "GET" && p == "/api/route"
		isOpen := r.Method == "GET" && sharePath.MatchString(p)
		isShare := r.Method == "POST" && p == "/api/shared"
		if !isHome && !isCalc && !isOpen && !isShare {
			next.ServeHTTP(out, r)
			return
		}
		when := now().In(moscow)
		day := when.Format("2006-01-02")
		tally := func(kind, cell string) { add(countKey{day, kind, cell}) }
		w := trackedResponse(out)
		w.capture = isCalc
		first := false
		if isHome && r.Header.Get("X-Forwarded-Proto") == "https" {
			if ck, err := r.Cookie("pv_stats_day"); err != nil || ck.Value != day {
				first = true
				midnight := time.Date(when.Year(), when.Month(), when.Day()+1, 0, 0, 0, 0, moscow)
				http.SetCookie(w, &http.Cookie{Name: "pv_stats_day", Value: day, Path: "/", Expires: midnight, Secure: true, HttpOnly: true, SameSite: http.SameSiteLaxMode})
			}
		}
		var o routeObservation
		if isCalc {
			r = r.WithContext(context.WithValue(r.Context(), observationKey{}, &o))
		}
		next.ServeHTTP(w, r)
		if isCalc {
			if strings.HasPrefix(w.Header().Get("Content-Type"), routeStream) {
				w.code = o.status
			}
			if o.code == "" {
				var body struct{ Code string }
				_ = json.Unmarshal(w.body, &body)
				o.code = body.Code
			}
			reportRouteOps(when, &o, w.code, o.code, addOps)
		}
		switch {
		case isHome && (w.code == 200 || w.code == 304):
			tally("views", "")
			if first && r.Header.Get("X-Forwarded-Proto") == "https" {
				tally("browser_days", "")
			}
		case isOpen && w.code == 200:
			tally("link_reads", "")
		case isShare && w.code == 201:
			tally("shares", "")
		case isCalc:
			switch w.code {
			case 200:
				tally("route_ok", "")
			case 422, 503:
				switch o.code {
				case "point_not_in_water", "no_connected_path", "query_budget_exceeded":
					tally(o.code, "")
					for _, c := range routeCells(r.URL.Query()) {
						tally(o.code, c)
					}
				case "busy", "router_unavailable":
					tally(o.code, "")
				case "queue_timeout":
					tally("busy", "")
				default:
					tally("route_other", "")
				}
			case 400:
				tally("route_bad", "")
			default:
				if w.code >= 500 {
					tally("route_other", "")
				}
			}
		}
	})
}
