package main

import (
	"errors"
	"io"
	"mime/quotedprintable"
	"net/http"
	"net/http/httptest"
	"net/mail"
	"strings"
	"testing"
)

func TestFeedback(t *testing.T) {
	sendCount := 0
	var got feedbackMessage
	cfg := feedbackConfig{origin: "https://water.example.com", send: func(m feedbackMessage) error { sendCount++; got = m; return nil }}
	endpoint := withFeedback(http.NotFoundHandler(), cfg)
	call := func(h http.Handler, method, origin, body string) *httptest.ResponseRecorder {
		w := httptest.NewRecorder()
		r := httptest.NewRequest(method, "/api/feedback", strings.NewReader(body))
		if origin != "" {
			r.Header.Set("Origin", origin)
		}
		r.Header.Set("Content-Type", "application/json")
		h.ServeHTTP(w, r)
		return w
	}
	off := withFeedback(http.NotFoundHandler(), feedbackConfig{})
	if r := call(off, "GET", "", ""); r.Code != 200 || !strings.Contains(r.Body.String(), "false") {
		t.Fatal(r.Code, r.Body.String())
	}
	if r := call(off, "POST", cfg.origin, "{}"); r.Code != 503 {
		t.Fatal(r.Code)
	}
	if r := call(endpoint, "GET", "", ""); r.Code != 200 || !strings.Contains(r.Body.String(), "true") {
		t.Fatal(r.Code)
	}
	if r := call(endpoint, "POST", "https://other.example.com", `{"message":"example"}`); r.Code != 403 {
		t.Fatal(r.Code)
	}
	for _, body := range []string{`{"message":" "}`, `{"message":"hello","reply":"a@example.net\r\nBCC: b@example.net"}`, `{"message":"x","extra":"y"}`, `{"message":"x"}{}`, `{"message":"` + strings.Repeat("x", 17000) + `"}`} {
		if r := call(endpoint, "POST", cfg.origin, body); r.Code != 400 {
			t.Fatal(r.Code)
		}
	}
	if r := call(endpoint, "POST", cfg.origin, `{"message":"spam","website":"filled"}`); r.Code != 204 || sendCount != 0 {
		t.Fatal(r.Code, sendCount)
	}
	for i := 0; i < 12; i++ {
		if r := call(endpoint, "POST", cfg.origin, `{"message":"РњР°СЂС€СЂСѓС‚","reply":"reply@example.net"}`); r.Code != 204 {
			t.Fatal(i, r.Code)
		}
	}
	if sendCount != 12 || got.Message != "РњР°СЂС€СЂСѓС‚" || got.Reply != "reply@example.net" {
		t.Fatal(sendCount, got)
	}
	if r := call(endpoint, "POST", cfg.origin, `{"message":"one more"}`); r.Code != 429 {
		t.Fatal(r.Code)
	}
	failed := withFeedback(http.NotFoundHandler(), feedbackConfig{origin: cfg.origin, send: func(feedbackMessage) error { return errors.New("private upstream error") }})
	if r := call(failed, "POST", cfg.origin, `{"message":"example"}`); r.Code != 503 || strings.Contains(r.Body.String(), "private") {
		t.Fatal(r.Code, r.Body.String())
	}
}
func TestFeedbackEmail(t *testing.T) {
	data := feedbackEmail("service@example.com", "owner@example.com", feedbackMessage{Message: "РџСЂРѕРІРµСЂРєР° С„РѕСЂРјС‹", Reply: "reply@example.net"})
	m, err := mail.ReadMessage(strings.NewReader(string(data)))
	if err != nil {
		t.Fatal(err)
	}
	if m.Header.Get("Reply-To") != "<reply@example.net>" || m.Header.Get("To") != "<owner@example.com>" {
		t.Fatal(m.Header)
	}
	body, err := io.ReadAll(quotedprintable.NewReader(m.Body))
	if err != nil || !strings.Contains(string(body), "РџСЂРѕРІРµСЂРєР° С„РѕСЂРјС‹") {
		t.Fatal(err, string(body))
	}
}
