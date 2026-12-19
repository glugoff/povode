package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

func opRow(at time.Time, kind string, n int) countRow {
	at = at.In(moscow)
	return countRow{countKey{at.Format("2006-01-02"), kind, at.Format("h15")}, n}
}

type memorySampler struct {
	root     string
	previous map[string]int
}

func (s *memorySampler) sample(at time.Time, add func(countRow)) {
	content, err := os.ReadFile(filepath.Join(s.root, "memory.current"))
	if err != nil {
		return
	}
	bytes, err := strconv.ParseUint(strings.TrimSpace(string(content)), 10, 64)
	if err != nil {
		return
	}
	add(opRow(at, "op_mem_samples", 1))
	if mb := int(bytes >> 20); mb > 0 {
		add(opRow(at, "op_mem_mb", mb))
	}
	if pressure, err := os.ReadFile(filepath.Join(s.root, "memory.pressure")); err == nil {
		var stall float64
		if _, err := fmt.Sscanf(string(pressure), "some avg10=%f", &stall); err == nil && stall >= 5 {
			add(opRow(at, "op_mem_pressure", 1))
		}
	}
	events, err := os.ReadFile(filepath.Join(s.root, "memory.events"))
	if err != nil {
		return
	}
	next := make(map[string]int, 3)
	for _, line := range strings.Split(string(events), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		name := fields[0]
		if name != "high" && name != "oom_kill" {
			continue
		}
		value, e := strconv.Atoi(fields[1])
		if e != nil || value < 0 {
			continue
		}
		next[name] = value
		if old, ok := s.previous[name]; ok && value > old {
			delta := min(value-old, 100000)
			kind := "op_mem_high"
			if name == "oom_kill" {
				kind = "op_oom"
			}
			add(opRow(at, kind, delta))
		}
	}
	s.previous = next
}

func reportRouteOps(at time.Time, o *routeObservation, status int, code string, add func(countRow)) {
	put := func(kind string, n int) {
		if n > 0 {
			add(opRow(at, kind, n))
		}
	}
	if o.waited {
		put("op_queued", 1)
		put("op_wait_ms", int(o.waiting.Milliseconds()))
	}
	if o.rejected {
		put("op_full", 1)
	}
	if o.canceled {
		put("op_canceled", 1)
	}
	if o.running > 0 {
		put("op_runs", 1)
		put("op_run_ms", max(1, int(o.running.Milliseconds())))
	}
	if status == 200 {
		put("op_ok", 1)
	}
	if code == "queue_timeout" || code == "query_budget_exceeded" {
		put("op_timeout", 1)
	}
	if code == "router_unavailable" {
		put("op_unavailable", 1)
	}
}
