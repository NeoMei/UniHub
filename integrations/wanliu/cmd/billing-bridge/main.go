// Run alongside an existing native relay when its binary and UI are managed separately.
package main

import (
	"context"
	"errors"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"
	"time"

	unihub "github.com/QuantumNous/new-api/service/wanliubilling"
	"github.com/gin-gonic/gin"
)

func main() {
	cfg := unihub.ConfigFromEnv()
	native := cfg.UpstreamBaseURL != "" && cfg.UpstreamAPIKey != ""
	ocr := cfg.OCRUpstreamBaseURL != "" && cfg.OCRUpstreamAPIKey != ""
	if !cfg.Enabled || cfg.UpstreamSimulator || cfg.InternalURL == "" || cfg.ServiceToken == "" || (!native && !ocr) {
		log.Fatal("missing production billing configuration")
	}
	gin.SetMode(gin.ReleaseMode)
	router := gin.New()
	router.Use(gin.Recovery())
	client := unihub.NewClient(cfg)
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	if dir := os.Getenv("UNIHUB_RECEIPT_STATE_DIR"); dir != "" && native {
		receipts, err := unihub.StartNativeReconciler(context.Background(), client, dir)
		if err != nil {
			log.Fatal(err)
		}
		defer receipts.Close()
	}
	unihub.Register(router, client)
	port := os.Getenv("UNIHUB_BRIDGE_PORT")
	if port == "" {
		port = "14151"
	}
	n, err := strconv.Atoi(port)
	if err != nil || n < 1 || n > 65535 {
		log.Fatal("invalid bridge port")
	}
	server := &http.Server{Addr: net.JoinHostPort("127.0.0.1", port), Handler: router, ReadHeaderTimeout: 10 * time.Second, ReadTimeout: 60 * time.Second, IdleTimeout: 60 * time.Second}
	done := make(chan error, 1)
	go func() { done <- server.ListenAndServe() }()
	select {
	case err := <-done:
		if !errors.Is(err, http.ErrServerClosed) {
			log.Fatal(err)
		}
	case <-ctx.Done():
		drain, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
		defer cancel()
		if err := server.Shutdown(drain); err != nil {
			log.Print(err)
		}
	}
}
