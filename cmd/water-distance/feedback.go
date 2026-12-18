package main

import (
	"bytes"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/http"
	"net/mail"
	"net/smtp"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"
)

type feedbackMessage struct {
	Message string `json:"message"`
	Reply   string `json:"reply"`
	Website string `json:"website"`
}
type feedbackConfig struct {
	origin string
	send   func(feedbackMessage) error
}

func emailAddress(raw string) bool {
	if len(raw) == 0 || len(raw) > 254 || strings.IndexFunc(raw, func(r rune) bool { return r < 33 || r > 126 }) >= 0 {
		return false
	}
	a, err := mail.ParseAddress(raw)
	return err == nil && a.Address == raw && a.Name == "" && strings.Contains(raw, "@")
}

func configuredFeedback() feedbackConfig {
	addr := os.Getenv("DISTANCE_FEEDBACK_SMTP")
	if addr == "" {
		return feedbackConfig{}
	}
	host, _, err := net.SplitHostPort(addr)
	origin := os.Getenv("DISTANCE_FEEDBACK_ORIGIN")
	from := os.Getenv("DISTANCE_FEEDBACK_FROM")
	to := os.Getenv("DISTANCE_FEEDBACK_TO")
	u, originErr := url.Parse(origin)
	dir := os.Getenv("CREDENTIALS_DIRECTORY")
	if err != nil || host == "" || originErr != nil || u.Scheme != "https" || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.Fragment != "" || !emailAddress(from) || !emailAddress(to) || dir == "" {
		log.Print("feedback disabled: invalid SMTP configuration")
		return feedbackConfig{}
	}
	secret, err := os.ReadFile(filepath.Join(dir, "smtp-password"))
	password := strings.TrimSpace(string(secret))
	if err != nil || password == "" || len(password) > 512 {
		log.Print("feedback disabled: missing SMTP credential")
		return feedbackConfig{}
	}
	return feedbackConfig{origin: origin, send: func(m feedbackMessage) error {
		conn, err := tls.DialWithDialer(&net.Dialer{Timeout: 5 * time.Second}, "tcp", addr, &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12})
		if err != nil {
			return err
		}
		defer conn.Close()
		if err = conn.SetDeadline(time.Now().Add(6 * time.Second)); err != nil {
			return err
		}
		c, err := smtp.NewClient(conn, host)
		if err != nil {
			return err
		}
		defer c.Close()
		if err = c.Auth(smtp.PlainAuth("", from, password, host)); err != nil {
			return err
		}
		if err = c.Mail(from); err != nil {
			return err
		}
		if err = c.Rcpt(to); err != nil {
			return err
		}
		w, err := c.Data()
		if err != nil {
			return err
		}
		if _, err = w.Write(feedbackEmail(from, to, m)); err != nil {
			return err
		}
		if err = w.Close(); err != nil {
			return err
		}
		// DATA acceptance is the delivery handoff; do not retry an accepted message.
		_ = c.Quit()
		return nil
	}}
}

func feedbackEmail(from, to string, m feedbackMessage) []byte {
	var b bytes.Buffer
	fmt.Fprintf(&b, "From: %s\r\nTo: %s\r\nDate: %s\r\nSubject: %s\r\n",
		(&mail.Address{Address: from}).String(), (&mail.Address{Address: to}).String(),
		time.Now().Format(time.RFC1123Z), mime.BEncoding.Encode("UTF-8", "РџРѕ РІРѕРґРµ: РѕР±СЂР°С‚РЅР°СЏ СЃРІСЏР·СЊ"))
	if emailAddress(m.Reply) {
		fmt.Fprintf(&b, "Reply-To: %s\r\n", (&mail.Address{Address: m.Reply}).String())
	}
	b.WriteString("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n")
	enc := quotedprintable.NewWriter(&b)
	_, _ = io.WriteString(enc, "РЎРѕРѕР±С‰РµРЅРёРµ РїРѕСЃРµС‚РёС‚РµР»СЏ СЃР°Р№С‚Р° В«РџРѕ РІРѕРґРµВ»:\r\n\r\n"+m.Message)
	_ = enc.Close()
	return b.Bytes()
}

func withFeedback(next http.Handler, cfg feedbackConfig) http.Handler {
	var mu sync.Mutex
	var sent []time.Time
	slot := make(chan struct{}, 1)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/feedback" {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		switch r.Method {
		case http.MethodGet:
			w.Header().Set("Content-Type", "application/json; charset=utf-8")
			_ = json.NewEncoder(w).Encode(map[string]bool{"enabled": cfg.send != nil})
			return
		case http.MethodPost:
		default:
			w.Header().Set("Allow", "GET, POST")
			errJSON(w, 405, "method_not_allowed", "РњРµС‚РѕРґ РЅРµ РїРѕРґРґРµСЂР¶РёРІР°РµС‚СЃСЏ.")
			return
		}
		if cfg.send == nil {
			errJSON(w, 503, "feedback_unavailable", "РћР±СЂР°С‚РЅР°СЏ СЃРІСЏР·СЊ РІСЂРµРјРµРЅРЅРѕ РЅРµРґРѕСЃС‚СѓРїРЅР°.")
			return
		}
		if r.Header.Get("Origin") != cfg.origin {
			errJSON(w, 403, "bad_origin", "РћС‚РєСЂРѕР№ С„РѕСЂРјСѓ РЅР° СЃР°Р№С‚Рµ.")
			return
		}
		media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || media != "application/json" {
			errJSON(w, 415, "bad_type", "РћР¶РёРґР°РµС‚СЃСЏ JSON.")
			return
		}
		d := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10))
		d.DisallowUnknownFields()
		var m feedbackMessage
		if d.Decode(&m) != nil || d.Decode(new(any)) != io.EOF {
			errJSON(w, 400, "bad_feedback", "РџСЂРѕРІРµСЂСЊ СЃРѕРѕР±С‰РµРЅРёРµ.")
			return
		}
		if m.Website != "" {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		m.Message = strings.TrimSpace(m.Message)
		m.Reply = strings.TrimSpace(m.Reply)
		if m.Message == "" || utf8.RuneCountInString(m.Message) > 2000 ||
			strings.IndexFunc(m.Message, func(k rune) bool { return unicode.IsControl(k) && k != '\r' && k != '\n' && k != '\t' }) >= 0 ||
			(m.Reply != "" && !emailAddress(m.Reply)) {
			errJSON(w, 400, "bad_feedback", "РџСЂРѕРІРµСЂСЊ СЃРѕРѕР±С‰РµРЅРёРµ Рё РїРѕС‡С‚Сѓ.")
			return
		}
		select {
		case slot <- struct{}{}:
			defer func() { <-slot }()
		default:
			w.Header().Set("Retry-After", "15")
			errJSON(w, 429, "feedback_busy", "РџРѕРїСЂРѕР±СѓР№ С‡СѓС‚СЊ РїРѕР·Р¶Рµ.")
			return
		}
		now := time.Now()
		mu.Lock()
		for len(sent) > 0 && now.Sub(sent[0]) >= time.Hour {
			sent = sent[1:]
		}
		if len(sent) >= 12 {
			retry := int(time.Until(sent[0].Add(time.Hour)).Seconds()) + 1
			mu.Unlock()
			w.Header().Set("Retry-After", fmt.Sprint(retry))
			errJSON(w, 429, "feedback_limit", "РџРѕРїСЂРѕР±СѓР№ С‡СѓС‚СЊ РїРѕР·Р¶Рµ.")
			return
		}
		sent = append(sent, now)
		mu.Unlock()
		if err := cfg.send(m); err != nil {
			log.Print("feedback delivery failed")
			errJSON(w, 503, "feedback_unavailable", "РџРёСЃСЊРјРѕ РЅРµ РѕС‚РїСЂР°РІРёР»РѕСЃСЊ. РџРѕРїСЂРѕР±СѓР№ РїРѕР·Р¶Рµ.")
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})
}
